/** Reading a repository part by part, for whoever keeps a learner in front of it. The forge is made up. */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { folderNamed } from "../src/core/codebase.js";
import { studyChange, studyCodebase, type StudyPart } from "../src/core/codebase-study.js";
import { madeGitHub } from "./fixtures/codebase/made-github.js";
import { NOTES, NOTES_NEXT } from "./fixtures/codebase/notes-repository.js";

setDefaultTimeout(60_000);
let cwd: string;
beforeAll(() => { cwd = mkdtempSync(join(tmpdir(), "keating-study-")); });
afterAll(() => { rmSync(cwd, { recursive: true, force: true }); });

const hub = () => ({ license: "MIT", commits: [
  { message: "Keep notes in one file\n\nA folder of small files is hard to search, because each has to be opened.", on: "2026-02-03T10:00:00Z", files: NOTES },
  { message: "List every note\n\nFind needs a word, and sometimes there is none to look for.", by: "Tomas Reyes", on: "2026-05-02T09:00:00Z", files: NOTES_NEXT },
] });

async function partsOf(folder: string, name: string, more: Partial<Parameters<typeof studyCodebase>[2]>) {
  const parts: StudyPart[] = [];
  await studyCodebase(folder, name, { now: Date.now, progress: () => undefined, ...more }, (part) => { if (part.kind !== "progress") parts.push(part); });
  return parts;
}

test("a repository on a forge is told in parts, and the same commit costs nothing the next time", async () => {
  const { fetch, since } = madeGitHub("acme/jotter", hub());
  const [read, lessons, story] = await partsOf(cwd, "https://github.com/acme/jotter", { fetch });
  expect(read).toMatchObject({ kind: "read", copy: { place: { name: "acme/jotter", folder: null }, index: { repo: { owner: "acme", name: "jotter" } } } });
  if (lessons?.kind !== "lessons" || story?.kind !== "story") throw new Error("The parts came in another order.");
  expect(lessons.lessons.course.units.length).toBeGreaterThan(2);
  expect(story.story!.story.people.map(({ name }) => name)).toContain("Tomas Reyes");
  since();
  const again = await partsOf(cwd, "acme/jotter", { fetch });
  expect(again.map(({ kind }) => kind)).toEqual(["read", "lessons", "story"]);
  expect(since().questions).toBe(0);
});

test("without its past there is still a course, and it is said why the story is missing", async () => {
  const folder = mkdtempSync(join(cwd, "poor-"));
  const poor = { ...hub(), left: 3 };
  const { fetch } = madeGitHub("acme/jotter", poor);
  const [, lessons, story] = await partsOf(folder, "acme/jotter", { fetch });
  if (lessons?.kind !== "lessons" || story?.kind !== "story") throw new Error("The parts came in another order.");
  expect(story.story).toBeNull();
  expect(story.trouble).toContain("a story takes");
  expect(story.lessons.course.units).toHaveLength(lessons.lessons.course.units.length);
});

test("a folder can be named from home, as a shell would let it", async () => {
  expect(folderNamed("/work/here", "~")).toBe(homedir());
  expect(folderNamed("/work/here", "~/notes")).toBe(join(homedir(), "notes"));
  expect(folderNamed("/work/here", "~notes")).toBe("/work/here/~notes");
  await expect(partsOf(cwd, "~/no-such-folder-at-all", {})).rejects.toThrow("There is no folder ~/no-such-folder-at-all.");
});

test("a commit on a forge is gone through step by step", async () => {
  const { fetch, idOf } = madeGitHub("acme/jotter", hub());
  const change = await studyChange(cwd, "acme/jotter", [idOf(1)], { now: Date.now, progress: () => undefined, fetch });
  expect(change.title).toContain("List every note");
  expect(change.walkthrough.steps.length).toBeGreaterThan(3);
  expect(change.questions.questions.length).toBeGreaterThan(0);
});

test("stopping ends the reading with the reason it was given", async () => {
  const { fetch } = madeGitHub("acme/jotter", hub());
  const stopping = new AbortController();
  stopping.abort(new Error("enough"));
  await expect(partsOf(mkdtempSync(join(cwd, "stopped-")), "acme/jotter", { fetch, signal: stopping.signal })).rejects.toThrow("enough");
});
