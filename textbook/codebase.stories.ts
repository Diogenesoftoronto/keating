import type { CliRenderer } from "@opentui/core";
import { defineStories, story } from "textbook-sh";
import { atlasPlate, buildAtlas } from "../shared/codebase/atlas.js";
import { buildCourse } from "../shared/codebase/course.js";
import { courseStanding, emptyCourse } from "../shared/codebase/course-progress.js";
import { buildCodebaseIndex, buildTour, createMemorySource } from "../shared/codebase/index.js";
import { NOTES } from "../test/fixtures/codebase/notes-repository.js";
import { codeBlock, coursePage, linesAt, overviewPage, partsPage, pickPage, readingPage, type StudyPage } from "../src/tui/codebase/pages.js";
import { CodebaseScreen, type StudyPageMaker } from "../src/tui/host/codebase-screen.js";
import type { TerminalEnvironment } from "../src/tui/terminal-profile.js";
import { ASCII, LIGHT, StoryStage } from "./stage.js";

export default defineStories({
  title: "Keating/Codebase",
  component: "CodebaseScreen",
  description: "The pages about a codebase, for a small made-up project. Choosing leads nowhere here; the arrow keys and PgUp and PgDn work.",
});

const NOW = new Date("2026-12-29T10:00:00Z");
const { index, files } = await buildCodebaseIndex(createMemorySource({ name: "jotter", files: NOTES }));
const atlas = buildAtlas(index);
const course = buildCourse(index, files, { tour: buildTour(index, files) });

function screen(renderer: CliRenderer, maker: StudyPageMaker, options: { env?: TerminalEnvironment; rows?: number } = {}) {
  const stage = new StoryStage(renderer, "codebase", options.env);
  const page = new CodebaseScreen(renderer, stage.theme);
  page.visible = true;
  stage.add(page.root);
  stage.whenSized((columns, rows) => page.setPage({ columns, rows: Math.min(options.rows ?? rows, rows) }));
  const put = async () => { for (;;) await page.show(maker); };
  void put();
  stage.whenPressed((key) => {
    if (key.name === "up") page.move(-1);
    else if (key.name === "down") page.move(1);
    else if (key.name === "pageup") page.scroll(-1);
    else if (key.name === "pagedown") page.scroll(1);
  });
  return stage;
}

const overview = (rows: number): StudyPage => overviewPage({ now: NOW, title: "jotter", index, atlas, course, record: undefined, story: undefined, trouble: null, due: { questions: 3, fresh: 40 }, cardsDue: 4, isOnForge: false, rows });
const long = (): StudyPage => {
  const lines = linesAt(files, { path: "src/notebook.ts", startLine: 1, endLine: 41 })!;
  return { id: "code", title: "Code", explains: true, blocks: [{ kind: "words", text: "A line that is too long goes on in the next row, with a mark in the margin." }, { kind: "gap" }, codeBlock(index, lines, new Map([[8, "here"]]))], rows: [{ id: "next", label: "Next step" }] };
};

export const Choosing = story({ name: "Choosing one", description: "The project the learner is in first, then those opened before.", render: (renderer) => screen(renderer, () => pickPage({ now: NOW, here: { name: "/home/ada/jotter", title: "jotter", place: "~/jotter" }, known: [{ name: "acme/postbox", title: "acme/postbox", openedAt: new Date("2026-12-27T10:00:00Z"), due: 3, folder: null }], picks: [{ name: "karpathy/micrograd", title: "karpathy/micrograd", reason: "Backpropagation in about a hundred lines of Python." }] })) });
export const Reading = story({ name: "Reading one", description: "What is being read, and how far it is. Esc stops it.", render: (renderer) => screen(renderer, () => readingPage("acme/postbox", { phase: "fetching", filesDone: 84, filesTotal: 210, bytesDone: 0, bytesTotal: 0 })) });
export const Overview = story({ name: "Overview", description: "What it is, its parts in cells, where it starts, and what there is to do.", render: (renderer) => screen(renderer, () => overview(36)) });
export const OverviewLow = story({ name: "Overview on a low page", description: "A row for each part where frames would not fit.", render: (renderer) => screen(renderer, () => overview(17), { rows: 17 }) });
export const Parts = story({ name: "A part and its ties", description: "Marks say what the marked part uses and what uses it.", render: (renderer) => screen(renderer, (marked) => partsPage(atlas, "", marked ?? atlasPlate(atlas, "").rows[1]?.[0]?.id ?? null, 36)) });
export const Course = story({ name: "Course", description: "Units with what has been shown so far.", render: (renderer) => screen(renderer, () => coursePage(course, undefined, courseStanding(course, emptyCourse(NOW.getTime()), NOW.getTime()), NOW.getTime())) });
export const Code = story({ name: "Code", description: "Numbers, a mark for the line in question, and lines that go on.", render: (renderer) => screen(renderer, long) });
export const Ascii = story({ name: "ASCII and no color", description: "The overview in seven-bit characters.", render: (renderer) => screen(renderer, () => overview(36), { env: ASCII }) });
export const Light = story({ name: "Light theme", description: "The overview on the shared light palette.", render: (renderer) => screen(renderer, () => overview(36), { env: LIGHT }) });
