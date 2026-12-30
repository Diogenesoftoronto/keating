/** The script that builds the gallery, over a made-up GitHub and recordings of the other forges, and what it has published. Never touches the network. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkCitation, CODEBASE_ANALYSER_VERSION, courseLessons, GALLERY_PICKS, galleryFolder, isGalleryCatalogue, isStoryOf, STORY_SCHEMA_VERSION, validateCodebaseCourse, validateCodebaseIndex, validateCodebaseStory, validateCodebaseTour, validateQuestionBank,
  type CodebaseCourse, type CodebaseIndex, type CodebaseStory, type CodebaseTour, type FetchLike, type GalleryCatalogue, type GalleryPick, type QuestionBank,
} from "../shared/codebase/index.js";
import { buildGallery } from "../scripts/build-codebase-gallery.js";
import { madeGitHub, type MadeHub } from "./fixtures/codebase/made-github.js";
import { NOTES, NOTES_NEXT } from "./fixtures/codebase/notes-repository.js";
import { recorded, replay } from "./fixtures/codebase/replay.js";

let home: string;
beforeAll(() => { home = mkdtempSync(join(tmpdir(), "keating-gallery-")); });
afterAll(() => rmSync(home, { recursive: true, force: true }));

const JOTTER: GalleryPick = { owner: "acme", name: "jotter", license: "MIT", reason: "Small enough to read in an evening.", teaches: ["Finding text by word", "Keeping a file safe"] };
const ARGS: GalleryPick = { ...GALLERY_PICKS.find(({ name }) => name === "args")! };
const RAD_CI: GalleryPick = { kind: "radicle", id: "rad:z6QuhJTtgFCZGyQZhRMZmZKJ3SVG", owner: null, name: "rad-ci", license: "MIT", reason: "Runs a job the way a server would.", teaches: ["Running programs", "Reading settings"] };
const jotter = (more: Partial<MadeHub> = {}): MadeHub => ({ license: "MIT", description: "Short notes, found again by word", commits: [{ message: "Keep notes", on: "2026-11-01T10:00:00Z", files: NOTES }], ...more });

/** An empty gallery, and a network with one made-up repository on GitHub and one recorded on each of the other forges. */
function gallery(state: MadeHub) {
  const root = mkdtempSync(join(home, "web-"));
  const hub = madeGitHub("acme/jotter", state);
  const others = replay({ ...recorded("tangled-args"), ...recorded("radicle-rad-ci") });
  const fetch = ((url, init) => /^https:\/\/(?:api\.github|raw\.githubusercontent)\.com\//.test(url) ? hub.fetch(url, init) : others.fetch(url, init)) as FetchLike;
  const clock = { now: Date.parse("2026-12-29T10:00:00Z") };
  const read = <T>(path: string) => JSON.parse(readFileSync(join(root, "codebases", path), "utf8")) as T;
  return {
    root, hub, clock, read, asked: others.asked,
    async build(options: { picks?: readonly GalleryPick[]; only?: string[]; newest?: boolean; stories?: boolean } = {}) {
      const said: string[] = [];
      const problems = await buildGallery({ into: join(root, "codebases"), cache: join(root, "cache"), picks: [JOTTER], fetch, now: () => clock.now, say: (line) => { said.push(line); }, ...options });
      return { said, problems };
    },
    list: () => read<GalleryCatalogue>("index.json"),
    /** Every published file with its text. */
    all: () => Object.fromEntries((readdirSync(join(root, "codebases"), { recursive: true }) as string[]).filter((path) => path.endsWith(".json")).sort().map((path) => [path, readFileSync(join(root, "codebases", path), "utf8")])),
  };
}

describe("building the gallery", () => {
  test("makes every document of a repository on any forge, and the second time asks nobody anything", async () => {
    const { build, read, list, all, hub, asked, clock } = gallery(jotter());
    const { said, problems } = await build({ picks: [JOTTER, ARGS, RAD_CI] });
    expect(said.map((line) => line.split(":")[0])).toEqual(["acme/jotter", "tangled.org/bomb.sh/args", "radicle.network/z6QuhJTtgFCZGyQZhRMZmZKJ3SVG"]);
    expect(isGalleryCatalogue(list())).toBe(true);
    for (const entry of list().repositories) {
      const folder = galleryFolder(entry);
      const [index, tour, questions, course] = ["index", "tour", "questions", "course"].map((name) => read(`${folder}/${name}.json`));
      expect([validateCodebaseIndex(index), validateCodebaseTour(tour), validateQuestionBank(questions), validateCodebaseCourse(course)]).toEqual([true, true, true, true]);
      expect(new Set([index, tour, questions, course].map((document) => (document as CodebaseIndex).repo.sha))).toEqual(new Set([entry.sha]));
      expect(entry).toMatchObject({ stops: (tour as CodebaseTour).stops.length, questions: (questions as QuestionBank).questions.length, files: (index as CodebaseIndex).stats.analysedFiles });
    }
    expect(list().repositories[0]).toMatchObject({ ...JOTTER, description: "Short notes, found again by word", sha: hub.idOf(0), committedAt: "2026-11-01T10:00:00Z", defaultBranch: "main" });
    expect(read<CodebaseStory>("acme/jotter/story.json")).toMatchObject({ schemaVersion: STORY_SCHEMA_VERSION, repo: { sha: hub.idOf(0) }, readAt: "2026-12-29T10:00:00.000Z" });
    // The recordings know nothing about the past of these two.
    expect(problems.map((problem) => problem.split(". ")[0])).toEqual(["tangled.org/bomb.sh/args", "radicle.network/z6QuhJTtgFCZGyQZhRMZmZKJ3SVG"].map((name) => `${name}: its story is missing`));
    expect(Object.keys(all()).filter((path) => path.endsWith("story.json"))).toEqual(["acme/jotter/story.json"]);

    const before = all();
    hub.since();
    asked.length = 0;
    clock.now += 86_400_000;
    // A history that could not be read at this commit is not asked for on every run.
    const again = await build({ picks: [JOTTER, ARGS] });
    expect(again.problems).toEqual([]);
    expect(again.said[1]).toContain("no story yet (--stories asks for it again)");
    expect(hub.since()).toMatchObject({ questions: 0, files: [] });
    expect(asked).toEqual([]);
    // One that is no longer in the list is no longer in the catalogue, and nothing else is different.
    const { "index.json": _, ...documents } = all();
    const { "index.json": __, ...kept } = before;
    expect(documents).toEqual(kept);
    expect(list().repositories.map(({ name }) => name)).toEqual(["jotter", "args"]);
    const listed = all()["index.json"];
    clock.now += 86_400_000;
    await build({ picks: [JOTTER, ARGS] });
    expect(all()["index.json"]).toBe(listed!);
  });

  test("reads the histories again when it is told to, and keeps what it has when that fails", async () => {
    const state = jotter();
    const { build, read, hub, asked, clock } = gallery(state);
    await build({ picks: [JOTTER, ARGS] });
    hub.since();
    asked.length = 0;
    clock.now += 86_400_000;
    const { problems } = await build({ picks: [JOTTER, ARGS], stories: true });
    expect(problems.map((problem) => problem.split(". ")[0])).toEqual(["tangled.org/bomb.sh/args: its story is missing"]);
    expect(asked.length).toBeGreaterThan(0);
    expect(hub.since().files).toEqual([]);
    expect(read<CodebaseStory>("acme/jotter/story.json").readAt).toBe("2026-12-30T10:00:00.000Z");
    state.left = 0;
    state.resetAt = clock.now / 1000 + 600;
    clock.now += 60_000;
    expect((await build({ stories: true })).problems[0]).toStartWith("acme/jotter: its story is as it was, because it could not be read again. GitHub answers again after ");
    expect(read<CodebaseStory>("acme/jotter/story.json").readAt).toBe("2026-12-30T10:00:00.000Z");
  });

  test("asks again for a missing story once there is a newer commit", async () => {
    const { root, build, asked } = gallery(jotter());
    await build({ picks: [ARGS] });
    asked.length = 0;
    await build({ picks: [ARGS] });
    expect(asked).toEqual([]);
    // At the newest commit it was already, so there is nothing to ask for; what is kept of another commit is of no use.
    expect((await build({ picks: [ARGS], newest: true })).problems).toEqual([]);
    const kept = join(root, "cache", "tangled.org", "bomb.sh", "args.json");
    const held = JSON.parse(readFileSync(kept, "utf8")) as { repository: { sha: string }; isUntold?: true };
    expect(held.isUntold).toBe(true);
    writeFileSync(kept, JSON.stringify({ ...held, repository: { ...held.repository, sha: "0".repeat(40) } }));
    expect((await build({ picks: [ARGS], newest: true })).problems).toEqual([expect.stringContaining("tangled.org/bomb.sh/args: its story is missing.")]);
  });

  test("goes on where a limit stopped it", async () => {
    const state = jotter({ left: 4, resetAt: Date.parse("2026-12-29T10:30:00Z") / 1000 });
    const { build, all, hub, list } = gallery(state);
    const time = new Date("2026-12-29T10:30:00Z").toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    expect((await build()).problems).toEqual([`acme/jotter: its story is missing. GitHub answers again after ${time}; run this again then.`]);
    expect(Object.keys(all())).toEqual(["course", "index", "questions", "tour"].map((name) => `acme/jotter/${name}.json`).concat("index.json"));
    hub.since();
    state.left = 60;
    expect((await build()).problems).toEqual([]);
    expect(Object.keys(all())).toContain("acme/jotter/story.json");
    expect(hub.since().files).toEqual([]);
    // Not even the commit can be found when nothing is left.
    const none = gallery(jotter({ left: 0, resetAt: Date.parse("2026-12-29T10:30:00Z") / 1000 }));
    expect((await none.build()).problems).toEqual([`acme/jotter: GitHub's request limit for visitors without a token is used up for now. Run this again after ${time}.`]);
    expect(none.list().repositories).toEqual([]);
  });

  test("keeps a story that is published for the commit when its history is not at hand", async () => {
    const { build, root, all, hub } = gallery(jotter());
    await build();
    const before = all();
    rmSync(join(root, "cache"), { recursive: true });
    hub.since();
    expect((await build()).problems).toEqual([]);
    expect(all()).toEqual(before);
    // The commit, the repository and its files; not the history.
    expect(hub.since().questions).toBe(3);
  });

  test("stays at a commit until it is told to look for newer ones", async () => {
    const state = jotter();
    const { build, list, read, hub } = gallery(state);
    await build();
    state.commits.push({ message: "List every note", on: "2026-11-20T10:00:00Z", files: NOTES_NEXT });
    await build();
    expect(list().repositories[0]!.sha).toBe(hub.idOf(0));
    await build({ newest: true });
    expect(list().repositories[0]!.sha).toBe(hub.idOf(1));
    expect(read<CodebaseStory>("acme/jotter/story.json").repo.sha).toBe(hub.idOf(1));
  });

  test("asks in the last unit about a small change that its history holds", async () => {
    const rank = "src/search/rank.ts";
    const before = { ...NOTES, [rank]: NOTES[rank]!.replace("hits * 10", "hits * 5") };
    const { build, read, root, hub } = gallery(jotter({ givesPatches: true, commits: [
      { message: "Keep notes", on: "2026-11-01T10:00:00Z", files: before },
      { message: "Let the number of matches count for more", on: "2026-11-02T10:00:00Z", files: NOTES },
      { message: "docs: say how to install it", on: "2026-11-03T10:00:00Z", files: { ...NOTES, "docs/install.md": "# Install\n" } },
    ] }));
    const asked = () => courseLessons(read<CodebaseCourse>("acme/jotter/course.json")).flatMap(({ lesson }) => lesson.activities).flatMap((one) => one.kind === "change" ? [one.change] : []);
    const { said } = await build();
    expect(said[0]).toContain(`asks about ${hub.idOf(1).slice(0, 7)}`);
    expect(asked()).toMatchObject([{ from: hub.idOf(0), to: hub.idOf(1), title: "Let the number of matches count for more" }]);
    expect(asked()[0]!.files.filter(({ touched }) => touched).map(({ path }) => path)).toEqual([rank]);
    // It stays when the course is made again and the history is not at hand.
    const first = asked();
    rmSync(join(root, "cache"), { recursive: true });
    await build();
    expect(asked()).toEqual(first);
  });

  test("publishes nothing whose licence is another than the list says, and goes on with the rest", async () => {
    const state = jotter();
    const { build, root, list, hub } = gallery(state);
    const { problems } = await build({ picks: [{ ...JOTTER, license: "Apache-2.0" }, ARGS] });
    expect(problems).toEqual(["acme/jotter: its licence file says MIT, and the list says Apache-2.0. It is not published.", expect.stringContaining("tangled.org/bomb.sh/args: its story is missing.")]);
    expect(existsSync(join(root, "codebases", "acme"))).toBe(false);
    expect(list().repositories.map(({ name }) => name)).toEqual(["args"]);
    // What was published under a good licence stays, when a later commit changes it.
    await build();
    const { LICENSE: _, ...rest } = NOTES;
    state.commits.push({ message: "Take the licence away", on: "2026-11-20T10:00:00Z", files: rest });
    expect((await build({ newest: true })).problems).toEqual(["acme/jotter: its licence file says nothing Keating knows, and the list says MIT. It is not published."]);
    expect(list().repositories[0]!.sha).toBe(hub.idOf(0));
  });

  test("makes only those that are named, and says which there are", async () => {
    const { build, list } = gallery(jotter());
    await build({ picks: [JOTTER, ARGS], only: ["bomb.sh/args"] });
    expect(list().repositories.map(({ name }) => name)).toEqual(["args"]);
    await expect(build({ picks: [JOTTER, ARGS], only: ["jotted"] })).rejects.toThrow("The gallery has no jotted. It has acme/jotter, tangled.org/bomb.sh/args.");
  });
});

describe("the gallery that is published", () => {
  const root = join(import.meta.dir, "..", "web", "public", "codebases");
  const read = <T>(path: string) => JSON.parse(readFileSync(join(root, path), "utf8")) as T;
  const { repositories } = read<GalleryCatalogue>("index.json");

  test("has every pick, with the licence and the words of the list", () => {
    expect(isGalleryCatalogue(read("index.json"))).toBe(true);
    expect(repositories.map(({ kind, id, owner, name, reason, teaches, license }) => ({ ...(kind ? { kind, id } : {}), owner, name, license, reason, teaches }))).toEqual(GALLERY_PICKS.map((pick) => expect.objectContaining(pick)) as never);
    const folders = (readdirSync(root, { recursive: true }) as string[]).filter((path) => path.endsWith("/index.json")).map((path) => path.slice(0, -"/index.json".length)).sort();
    expect(folders).toEqual(repositories.map(galleryFolder).sort());
  });

  for (const entry of repositories) test(`${galleryFolder(entry)} holds together`, () => {
    const folder = galleryFolder(entry);
    const [index, tour, questions, course] = [read<CodebaseIndex>(`${folder}/index.json`), read<CodebaseTour>(`${folder}/tour.json`), read<QuestionBank>(`${folder}/questions.json`), read(`${folder}/course.json`)];
    expect([validateCodebaseIndex(index), validateCodebaseTour(tour), validateQuestionBank(questions), validateCodebaseCourse(course)]).toEqual([true, true, true, true]);
    // A change to the analyser asks for a new gallery: `bun scripts/build-codebase-gallery.ts`.
    expect({ made: index.analyser, sha: index.repo.sha, name: index.repo.name, owner: index.repo.owner, license: index.license?.spdx }).toEqual({ made: CODEBASE_ANALYSER_VERSION, sha: entry.sha, name: entry.name, owner: entry.owner, license: entry.license });
    const places = [...tour.stops, ...questions.questions.flatMap(({ citations }) => citations)].map(({ path, startLine, endLine }) => checkCitation(index, { path, startLine, endLine }));
    expect(places.filter(({ ok }) => !ok)).toEqual([]);
    expect([tour.stops.length, questions.questions.length]).toEqual([entry.stops, entry.questions]);
    // Who made it and why can be read on every forge.
    const story = read<CodebaseStory>(`${folder}/story.json`);
    expect([validateCodebaseStory(story), isStoryOf(index, story), story.repo.sha]).toEqual([true, true, entry.sha]);
    expect(statSync(join(root, folder, "index.json")).size).toBeLessThan(1_500_000);
  });
});
