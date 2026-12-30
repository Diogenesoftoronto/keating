/** The course of a repository, taken in a real browser from its first page to its last question. */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import {
	buildCodebaseIndex, buildCourse, buildQuestions, buildTour, courseChange, courseLessons, createMemorySource, createRepoSource, lessonOfStop, passMark, stopsTaught, targetOf, withChange,
	type ArrangeActivity, type CheckedActivity, type CodeActivity, type CodebaseCourse, type CourseUnit, type FetchLike, type LocatedRepo, type QuestionActivity, type QuestionQuote,
} from "../../../shared/codebase/index.js";
import { madeGitHub } from "../../../test/fixtures/codebase/made-github";
import { recorded, replay } from "../../../test/fixtures/codebase/replay";
import { RUNNABLE_NOTES } from "../../../test/fixtures/codebase/runnable-notes";
import { repositoryKey } from "../keating/codebase/address";
import type { CourseRecord } from "../keating/codebase/course-progress";
import { emptyProgress, withAnswer } from "../keating/codebase/progress";
import type { SavedCodebase } from "../keating/codebase/store";
import { openCodebaseSite, type CodebaseSite, type CodebaseVisit, type Kept, type VisitOptions } from "./fixtures/codebase-page";
import { CourseLearner } from "./fixtures/course-learner";

setDefaultTimeout(120_000);

const HOUR = 3_600_000;
const MONDAY = Date.parse("2027-01-04T09:00:00Z");

const said = (text: string): QuestionQuote => ({ text, title: "Issue 7", url: "https://github.com/acme/jotter/issues/7", date: "2026-01-02T03:04:05Z" });
const why = (id: string, right: string, words: string): CheckedActivity => ({
	id, kind: "question",
	question: {
		id, kind: "why", difficulty: "medium", stopId: null, module: ".", citations: [], quotes: [said(words)],
		question: { id, kind: "multiple_choice", level: "analysis", prompt: `What did people say about ${id.slice(6)}?`, choices: [{ id: "a", label: "Nothing at all" }, { id: "b", label: right }], correctAnswer: "b", explanation: "They wrote it down." },
	},
});
/** A unit that no index can give, as the story of a repository brings them. */
const STORY: CourseUnit = {
	id: "story", kind: "story", title: "Why it is here", outcome: "say why this exists and who looks after it", modules: [],
	lessons: [{ id: "story-1", title: "The first problem", aim: "Say what it was made for.", minutes: 4, activities: [
		why("story-start", "Notes got lost between files", "I keep losing track of which file a note is in."),
		{ id: "story-told", kind: "account", title: "One file for every note", text: "Notes used to be spread over many files.", basis: "stated", quotes: [said("I keep losing track of which file a note is in."), { ...said("and then I write it down a second time"), isCutBefore: true, isCutAfter: true }], citation: null, change: { pull: 7 } },
	] }],
	checkpoint: [{ id: "story-check-1", activities: [
		why("story-search", "It should find words, not only titles", "Search by word, please. I never remember the title."),
		why("story-width", "Lines were cut on small screens", "On my phone every note is cut off in the middle."),
		why("story-tags", "They wanted to group notes", "I would like to see only what is about the shop."),
	] }],
};

const CHANGE = {
	sha: "b".repeat(40), parents: [{ sha: "a".repeat(40) }],
	commit: { message: "Rank newer notes first\n\nThe latest one is usually what people are after.", author: { name: "Wren Halloway", date: "2027-01-02T10:00:00Z" }, committer: { date: "2027-01-02T10:00:00Z" } },
	files: [{ filename: "src/search/rank.ts", status: "modified", additions: 1, deletions: 1, patch: "@@ -14,3 +14,3 @@\n   const age = (now - note.created) / DAY;\n-  return hits * 10 - Math.min(age, 9);\n+  return hits * 5 - Math.min(age, 30);\n }" }],
};
const outside = {
	// The first page would read the story of the repository, which these journeys do without.
	"https://api.github.com/rate_limit": () => ({ resources: { core: { limit: 60, remaining: 0, reset: MONDAY / 1000 + 3600 } } }),
	"https://api.github.com/repos/acme/jotter/commits?": () => [CHANGE],
	[`https://api.github.com/repos/acme/jotter/commits/${CHANGE.sha}`]: () => CHANGE,
};

let site: CodebaseSite;
let kept: Kept;
let course: CodebaseCourse;
let key: string;

beforeAll(async () => {
	const memory = createMemorySource({ files: RUNNABLE_NOTES, name: "jotter", committedAt: "2027-01-01T10:00:00Z" });
	const source = { ...memory, describe: async () => ({ ...await memory.describe(), kind: "github" as const, owner: "acme", defaultBranch: "main" }) };
	const { index, files } = await buildCodebaseIndex(source);
	const tour = buildTour(index, files);
	const questions = buildQuestions(index, files, { tour });
	course = buildCourse(index, files, { tour, questions, units: [{ place: "after-first", unit: STORY }] });
	key = repositoryKey(index.repo);
	const codebase: SavedCodebase = {
		key, repo: index.repo, ref: null, defaultBranch: "main", description: "Short notes, kept in one file and found again by word", origin: "indexed",
		languages: index.stats.languages.map((share) => share.language), files: index.stats.analysedFiles, lines: index.stats.lines, questions: questions.questions.length,
		savedAt: MONDAY, openedAt: MONDAY, checkedAt: MONDAY, documents: { index, tour, questions, course, updates: [], blobs: {} },
	};
	kept = { codebase, texts: Object.fromEntries(files) };
	site = await openCodebaseSite();
});
afterAll(() => site?.close());

const visit = (path: string, options: Partial<VisitOptions> = {}) => site.visit({ path, at: MONDAY, kept: [kept], outside, ...options });
const learnerOn = ({ page }: CodebaseVisit) => new CourseLearner(page, { touched: ["src/search/rank.ts"] });
const recordOf = async (visit: CodebaseVisit): Promise<CourseRecord> => (await visit.progress(key)).course!;
const unitOf = (kind: CourseUnit["kind"]) => course.units.find((unit) => unit.kind === kind)!;
const page = (search: Record<string, string>) => `/code/acme/jotter?${new URLSearchParams({ view: "course", ...search })}`;
const kindsOf = (activities: readonly CodeActivity[]) => new Set(activities.map((activity) => activity.kind));
const plain = (text: string) => text.replace(/`/g, "");

/** Begins the checkpoint of a unit from its own page. */
async function begin(learner: CourseLearner, visit: CodebaseVisit, unit: CourseUnit, label: string) {
	await visit.page.getByRole("region", { name: "Checkpoint" }).waitFor();
	await learner.press(label);
	await visit.page.getByRole("article", { name: "Question 1 of" }).waitFor();
	expect(await visit.page.getByRole("navigation", { name: "The course" }).count(), `what the lessons of ${unit.id} are called stays out of sight`).toBe(0);
}

test.concurrent("a course begins on the first page, and a checkpoint that went wrong can be taken again with other questions", async () => {
	const opened = await visit("/code/acme/jotter");
	const { page: at, problems } = opened;
	const learner = learnerOn(opened);
	const [first] = course.units;
	await learner.press("Start the course");
	await learner.press("Start with unit 1");
	for (const [position, lesson] of first!.lessons.entries()) {
		await learner.takeLesson(lesson);
		await learner.press(position < first!.lessons.length - 1 ? "Next lesson" : "Go to the checkpoint");
	}
	const { activities } = await recordOf(opened);
	const steps = first!.lessons.flatMap((lesson) => lesson.activities);
	for (const step of steps) expect(activities[step.id], step.id).toMatchObject(step.kind === "read" || step.kind === "cards" ? { kind: "exposure", tries: 1 } : { kind: "independent", credit: 1, tries: 1 });

	const [set, other] = first!.checkpoint;
	const needed = passMark(set!.activities.length);
	await begin(learner, opened, first!, "Begin");
	await learner.sit(set!, set!.activities.length - needed + 1);
	await at.getByRole("heading", { name: new RegExp(`and it takes ${needed}$`) }).waitFor();
	expect(await at.locator(".cc-results > li").count()).toBe(set!.activities.length);
	expect(await at.locator(".cc-after button").count()).toBeGreaterThan(1);
	await learner.press("Back to the unit");
	await at.getByText("Not shown yet").first().waitFor();
	expect((await recordOf(opened)).sittings[first!.id]).toMatchObject([{ set: set!.id, purpose: "show" }]);

	expect(other!.activities.some((one) => set!.activities.some((asked) => asked.id === one.id))).toBe(false);
	await begin(learner, opened, first!, "Try again");
	await learner.sit(other!);
	await at.getByRole("heading", { name: /^Shown: / }).waitFor();
	await at.getByRole("navigation", { name: "The course" }).getByText(`1 of ${course.units.length} units shown`).waitFor();
	await at.goto(new URL("/code/", at.url()).href);
	await at.getByRole("region", { name: "Carry on" }).getByText(`1 of ${course.units.length} units shown`).waitFor();
	expect(problems).toEqual([]);
	await opened.close();
});

test.concurrent("a lesson has one of every kind of thing to do, on a phone too", async () => {
	const { units } = course;
	expect([...kindsOf(units.flatMap((unit) => unit.lessons).flatMap((lesson) => lesson.activities))].sort()).toEqual(["account", "arrange", "cards", "change", "explain", "impact", "question", "read", "trace", "try", "wire"] satisfies Array<CodeActivity["kind"]>);
	const opened = await visit(page({}), { viewport: { width: 390, height: 844 } });
	const { page: at, problems } = opened;
	const learner = learnerOn(opened);
	const met = new Set<string>();
	for (const { unit, lesson } of courseLessons(course)) {
		const kinds = kindsOf(lesson.activities);
		if ([...kinds].every((kind) => met.has(kind))) continue;
		await at.goto(new URL(page({ lesson: lesson.id }), at.url()).href);
		await learner.takeLesson(lesson, async () => {
			const { width, content } = await at.evaluate(() => ({ width: innerWidth, content: document.documentElement.scrollWidth }));
			expect(content, `${lesson.id} fits across`).toBeLessThanOrEqual(width);
		});
		const { activities } = await recordOf(opened);
		for (const { id, kind } of lesson.activities) {
			const seen = kind === "read" || kind === "cards" || kind === "account";
			// Nobody but the learner judged the explanation, so it cannot count for more than help.
			expect(activities[id], id).toMatchObject(seen ? { kind: "exposure" } : { credit: 1, kind: kind === "explain" ? "assisted" : unit.kind === "change" ? "transfer" : "independent" });
			met.add(kind);
		}
	}
	expect(met.size).toBe(11);
	expect(problems).toEqual([]);
	await opened.close();
});

test.concurrent("what was shown is asked again a day later from memory, and then the course is finished", async () => {
	let opened = await visit(page({}));
	let learner = learnerOn(opened);
	for (const unit of course.units) {
		// Someone who knows a part already can show it without its lessons.
		await opened.page.goto(new URL(page({ unit: unit.id }), opened.page.url()).href);
		await begin(learner, opened, unit, "Begin");
		await learner.sit(unit.checkpoint[0]!);
		await opened.page.getByRole("heading", { name: /^Shown: / }).waitFor();
	}
	const asked = course.units.filter((unit) => unit.kind !== "change");
	expect((await recordOf(opened)).finishedAt).toBeUndefined();
	opened = await opened.later("/code/acme/jotter?view=course", MONDAY + 2 * HOUR);
	await opened.page.getByRole("heading", { name: /^The next questions come / }).waitFor();

	opened = await opened.later("/code/acme/jotter", MONDAY + 26 * HOUR);
	learner = learnerOn(opened);
	for (const [position, unit] of asked.entries()) {
		await learner.press("Answer from memory");
		await begin(learner, opened, unit, "Answer from memory");
		await learner.sit(unit.checkpoint[1] ?? unit.checkpoint[0]!);
		await opened.page.getByRole("heading", { name: /^Still there: / }).waitFor();
		expect((await recordOf(opened)).finishedAt !== undefined).toBe(position === asked.length - 1);
	}
	await opened.page.goto(new URL(page({}), opened.page.url()).href);
	await opened.page.getByRole("heading", { name: "You have shown the whole course" }).waitFor();
	const { sittings } = await recordOf(opened);
	for (const unit of asked) expect(sittings[unit.id]!.map((sitting) => sitting.purpose)).toEqual(["show", "recall"]);
	expect(opened.problems).toEqual([]);
	await opened.close();
});

test.concurrent("looking something up turns a checkpoint into practice", async () => {
	const unit = unitOf("path");
	const opened = await visit(page({ unit: unit.id }));
	const learner = learnerOn(opened);
	await begin(learner, opened, unit, "Begin");
	await opened.page.getByRole("tab", { name: "Files" }).click();
	await opened.page.getByRole("tab", { name: "Course" }).click();
	await opened.page.getByText("You looked something up, so this one is practice now.").waitFor();
	await learner.sit(unit.checkpoint[0]!);
	await opened.page.getByRole("heading", { name: /^Practice: / }).waitFor();
	await learner.press("Back to the unit");
	await opened.page.getByText("Not shown yet").first().waitFor();
	expect((await recordOf(opened)).sittings[unit.id]).toMatchObject([{ helped: true }]);
	await opened.close();
});

test.concurrent("a lesson can be done with the keyboard alone", async () => {
	const lesson = courseLessons(course).find(({ lesson }) => lesson.activities[0]!.kind === "arrange")!.lesson;
	const [board, after] = lesson.activities as [ArrangeActivity, CodeActivity];
	const opened = await visit(page({ lesson: lesson.id }));
	const { page: at } = opened;
	const focused = (): Promise<string> => at.evaluate(() => { const node = document.activeElement; return node?.getAttribute("aria-label") ?? node?.textContent ?? ""; });
	const reach = async (name: RegExp) => {
		for (let presses = 0; presses < 80; presses += 1) {
			await at.keyboard.press("Tab");
			if (name.test(await focused())) return;
		}
		throw new Error(`The keyboard never came to ${name}.`);
	};
	await at.locator(".cc-arrange li").first().waitFor();
	const order = board.blocks.map((block) => block.id);
	for (const [place, id] of board.order.entries()) {
		const from = order.indexOf(id);
		if (from === place) continue;
		await at.locator("body").evaluate((body: HTMLElement) => { body.tabIndex = -1; body.focus(); });
		await reach(new RegExp(`^Statement ${from + 1} of `));
		for (let position = from; position > place; position -= 1) await at.keyboard.press("ArrowUp");
		// The keyboard stays with what it moved.
		expect(await focused()).toStartWith(`Statement ${place + 1} of `);
		order.splice(place, 0, ...order.splice(from, 1));
	}
	await reach(/^Check$/);
	await at.keyboard.press("Enter");
	await at.locator(".cb-verdict:focus").waitFor();
	expect(await focused()).toContain("Right.");
	await reach(/^Next$/);
	await at.keyboard.press("Enter");
	await at.getByText(`Step 2 of ${lesson.activities.length}`).first().waitFor();
	expect(await focused()).toBe(after.kind === "read" ? plain(after.title) : expect.any(String));
	await opened.close();
});

test.concurrent("a link to a stop of the old tour opens the lesson that reads it", async () => {
	const stop = kept.codebase.documents.tour.stops.find((one) => lessonOfStop(course, one.id))!;
	const { lesson, activity } = lessonOfStop(course, stop.id)!;
	const opened = await visit(`/code/acme/jotter?${new URLSearchParams({ view: "tour", stop: stop.id })}`);
	await opened.page.getByRole("article", { name: "What to read here" }).getByRole("heading", { name: plain(stop.title) }).waitFor();
	await opened.page.waitForURL((url: URL) => url.searchParams.get("view") === "course" && url.searchParams.get("lesson") === lesson.id && url.searchParams.get("step") === activity);
	expect(opened.problems).toEqual([]);
	await opened.close();
});

/** Every step of some kind, with the lesson that has it. */
const stepsOf = <Kind extends CodeActivity["kind"]>(kind: Kind) => courseLessons(course).flatMap(({ unit, lesson }) => lesson.activities.flatMap((one) => one.kind === kind ? [{ unit, lesson, step: one as Extract<CodeActivity, { kind: Kind }> }] : []));
const at = (step: { lesson: { id: string }; step: { id: string } }) => page({ lesson: step.lesson.id, step: step.step.id });
const isHinted = (one: CodeActivity): one is QuestionActivity => one.kind === "question" && one.question.kind !== "bug-hunt" && one.question.question.hint !== undefined;

test("only what a lesson reads is marked as part of the course", async () => {
	const { tour } = kept.codebase.documents;
	const read = stopsTaught(course, tour);
	const inCourse = [...new Set(read.map((stop) => stop.path))];
	// The tour goes to more places than the lessons do.
	const other = tour.stops.find((stop) => !inCourse.includes(stop.path))!;
	const opened = await visit(`/code/acme/jotter?${new URLSearchParams({ view: "files", path: other.path })}`);
	const { page: at, problems } = opened;
	const files = at.getByRole("tree", { name: "Files" });
	await files.getByRole("treeitem", { name: other.path.split("/").at(-1), exact: true }).waitFor();
	const about = (path: string) => at.getByRole("article", { name: `About ${path}` });
	await about(other.path).waitFor();
	expect(await about(other.path).getByRole("heading", { name: "In the course" }).count()).toBe(0);
	const closed = files.locator('[aria-expanded="false"]');
	while (await closed.count()) await closed.first().click();
	const marked = await files.locator('[role="treeitem"]:has([aria-label="in the course"])').evaluateAll((rows: HTMLElement[]) => rows.map((row) => row.title));
	expect(marked.sort()).toEqual(inCourse.sort());

	await at.keyboard.press("/");
	const finder = at.getByRole("dialog");
	await finder.getByText("In the course", { exact: true }).waitFor();
	for (const { title } of read.slice(0, 8)) expect(await finder.getByText(plain(title)).count(), title).toBeGreaterThan(0);
	expect(await finder.getByText(plain(other.title)).count()).toBe(0);
	expect(problems).toEqual([]);
	await opened.close();
});

test("an answer says truly what helped with it", async () => {
	const questions = stepsOf("question");
	const hinted = questions.find(({ step }) => isHinted(step))!;
	const opened = await visit(at(hinted));
	const learner = learnerOn(opened);
	await opened.page.locator(".shared-activity__hint summary").click();
	await learner.answer(hinted.step, true);
	await learner.press("Check");
	await opened.page.getByText("You opened the hint, so this counts as answered with help.").waitFor();
	expect((await recordOf(opened)).activities[hinted.step.id]).toMatchObject({ kind: "assisted", credit: 1 });

	// Looked at the code first, and never saw the answer.
	const other = questions.find(({ step }) => step !== hinted.step)!;
	await opened.page.goto(new URL(at(other), opened.page.url()).href);
	await opened.page.getByRole("button", { name: "Check", exact: true }).waitFor();
	await opened.page.getByRole("tab", { name: "Files" }).click();
	await opened.page.getByRole("tab", { name: "Course" }).click();
	await learner.answer(other.step, true);
	await learner.press("Check");
	await opened.page.getByText("The code, the tutor or the answer was in view, so this counts as answered with help.").waitFor();
	expect(opened.problems).toEqual([]);
	await opened.close();
});

test("a checkpoint offers no hint, and searching the code in between makes it practice", async () => {
	const unit = course.units.find((one) => one.checkpoint[0]!.activities.some(isHinted))!;
	const [set] = unit.checkpoint;
	const opened = await visit(page({ unit: unit.id }));
	const { page: at } = opened;
	const learner = learnerOn(opened);
	await begin(learner, opened, unit, "Begin");
	for (const [position, one] of set!.activities.entries()) {
		await at.getByRole("article", { name: `Question ${position + 1} of` }).waitFor();
		expect(await at.locator(".shared-activity__hint").count(), one.id).toBe(0);
		if (position === 0) {
			await at.keyboard.press("/");
			await at.getByRole("combobox", { name: "Find a file" }).fill("notes");
			await at.getByRole("option").first().waitFor();
			for (let presses = 0; presses < 3 && await at.getByRole("combobox", { name: "Find a file" }).isVisible(); presses += 1) await at.keyboard.press("Escape");
			await at.getByText("You looked something up, so this one is practice now.").waitFor();
		}
		await learner.answer(one, true);
		await learner.press(position === set!.activities.length - 1 ? "Answer and finish" : "Answer and go on");
	}
	await at.getByRole("heading", { name: /^Practice: / }).waitFor();
	expect((await recordOf(opened)).sittings[unit.id]).toMatchObject([{ helped: true }]);
	await opened.close();
});

test("a step that was answered yesterday is asked again, and its answer stays away until then", async () => {
	const question = stepsOf("question").find(({ step }) => step.question.kind !== "bug-hunt")!;
	const board = stepsOf("arrange")[0]!;
	const trace = stepsOf("trace")[0]!;
	let opened = await visit(at(question));
	const go = async (step: Parameters<typeof at>[0]) => { await opened.page.goto(new URL(at(step), opened.page.url()).href); };
	const press = (name: string) => learnerOn(opened).press(name);
	/** The answer is on the screen and written down. */
	const isTold = async ({ step }: Parameters<typeof at>[0]) => { await opened.page.locator(".cb-verdict").waitFor(); expect((await recordOf(opened)).activities[step.id]).toMatchObject({ kind: "independent", credit: 0 }); };
	await press("I don't know");
	await isTold(question);
	await go(board);
	await press("I don't know");
	await isTold(board);
	await go(trace);
	for (const position of trace.step.steps.keys()) { await press("I don't know"); await press(position === trace.step.steps.length - 1 ? "See where it ends" : "Go there"); }
	await isTold(trace);

	opened = await opened.later(at(question), MONDAY + 26 * HOUR);
	for (const { step, again } of [{ step: question, again: "Answer it again" }, { step: board, again: "Do it again" }]) {
		await go(step);
		await opened.page.getByText("You answered this yesterday. Try it again from memory, or").waitFor();
		expect(await opened.page.locator(".cb-verdict").count()).toBe(0);
		await learnerOn(opened).answer(step.step, true);
		await press("Check");
		await opened.page.locator(".cb-verdict").waitFor();
		expect((await recordOf(opened)).activities[step.step.id]).toMatchObject({ kind: "recall", credit: 1, tries: 2 });
		// Right after its answer was on the screen, the same answer says nothing.
		await press(again);
		await learnerOn(opened).answer(step.step, true);
		await press("Check");
		await opened.page.getByText("so this counts as answered with help").waitFor();
		expect((await recordOf(opened)).activities[step.step.id]).toMatchObject({ kind: "assisted", tries: 3 });
	}
	await go(trace);
	await opened.page.getByText("You answered this yesterday. Try it again from memory, or").waitFor();
	expect(await opened.page.getByRole("list", { name: "The path so far" }).innerText()).not.toContain(trace.step.end.symbol);
	// Nobody has to: the lesson goes on from there.
	await press("go on");
	await opened.page.getByText(/^(?:Step 2 of|The end of this lesson)/).first().waitFor();
	expect((await recordOf(opened)).activities[trace.step.id]).toMatchObject({ tries: 1 });
	expect(opened.problems).toEqual([]);
	await opened.close();
});

test("reading a lesson again starts the wait for questions from memory again", async () => {
	const { unit, lesson, step } = stepsOf("read").find(({ unit }) => unit.kind !== "change")!;
	let opened = await visit(page({ unit: unit.id }));
	await begin(learnerOn(opened), opened, unit, "Begin");
	await learnerOn(opened).sit(unit.checkpoint[0]!);
	expect((await recordOf(opened)).sittings[unit.id]).toMatchObject([{ endedAt: expect.any(Number) }]);
	opened = await opened.later(at({ lesson, step }), MONDAY + 13 * HOUR);
	await learnerOn(opened).press(/^(?:Next|Finish the lesson)$/);
	expect((await recordOf(opened)).activities[step.id]).toMatchObject({ kind: "exposure", tries: 1 });
	// The second time, too.
	opened = await opened.later(at({ lesson, step }), MONDAY + 26 * HOUR);
	await learnerOn(opened).press(/^(?:Next|Finish the lesson)$/);
	expect((await recordOf(opened)).activities[step.id]).toMatchObject({ tries: 2 });
	await opened.page.goto(new URL(page({ unit: unit.id }), opened.page.url()).href);
	const panel = opened.page.getByRole("region", { name: "Checkpoint" });
	await panel.getByText(/It is asked again /).waitFor();
	expect(await panel.getByRole("button", { name: "Answer from memory" }).count()).toBe(0);
	await opened.close();
});

test("an explanation that is half written is still there after a look at the code", async () => {
	const opened = await visit(at(stepsOf("explain")[0]!));
	const field = opened.page.getByRole("textbox", { name: "Your explanation" });
	await field.fill("It opens the notes and then");
	await opened.page.getByRole("tab", { name: "Files" }).click();
	await opened.page.getByRole("tab", { name: "Course" }).click();
	expect(await field.inputValue()).toBe("It opens the notes and then");
	await opened.page.reload();
	expect(await field.inputValue()).toBe("It opens the notes and then");
	await opened.close();
});

test("what is done in one tab outlives an answer in another", async () => {
	const [one, two] = stepsOf("question") as [ReturnType<typeof stepsOf<"question">>[number], ReturnType<typeof stepsOf<"question">>[number]];
	const opened = await visit(at(one));
	await opened.page.getByRole("button", { name: "Check", exact: true }).waitFor();
	const other = await opened.page.context().newPage();
	await other.goto(new URL(at(two), opened.page.url()).href);
	await other.getByRole("button", { name: "Check", exact: true }).waitFor();
	await learnerOn(opened).press("I don't know");
	await opened.page.locator(".cb-verdict").waitFor();
	expect(Object.keys((await recordOf(opened)).activities)).toEqual([one.step.id]);
	await other.getByRole("button", { name: "I don't know" }).click();
	await other.locator(".cb-verdict").waitFor();
	expect(Object.keys((await recordOf(opened)).activities).sort()).toEqual([one.step.id, two.step.id].sort());
	await opened.close();
});

test("what people wrote shows where it was cut, in the learner's own font, with room for a finger on what leads to it", async () => {
	const opened = await visit(page({ lesson: "story-1", step: "story-told" }), { viewport: { width: 390, height: 844 }, hasTouch: true });
	const words = opened.page.locator(".cb-words");
	await words.nth(1).waitFor();
	expect(await words.locator("blockquote").allTextContents()).toEqual(["I keep losing track of which file a note is in.", "… and then I write it down a second time …"]);
	const source = words.getByRole("link", { name: /^Issue 7/ }).first();
	expect((await source.boundingBox())!.height).toBeGreaterThanOrEqual(44);
	const font = () => words.locator("blockquote").first().evaluate((quote: HTMLElement) => getComputedStyle(quote).fontFamily);
	expect(await font()).not.toContain("Atkinson");
	await opened.page.evaluate(() => { document.documentElement.dataset.dyslexiaFont = "true"; });
	expect(await font()).toStartWith('"Atkinson Hyperlegible"');
	await opened.close();
});

test("practice does not take an answer that was just shown for one that is known", async () => {
	const { questions } = kept.codebase.documents.questions;
	const progress = questions.reduce((so, question) => withAnswer(so, question, 0, MONDAY - HOUR), emptyProgress(key, kept.codebase.repo.sha, MONDAY - HOUR));
	const opened = await visit("/code/acme/jotter?view=practice", { kept: [{ ...kept, progress }] });
	const learner = learnerOn(opened);
	await learner.press(/^Start \d+ questions$/);
	const card = opened.page.locator(".cb-round article.cb-question");
	await card.waitFor();
	const words: string = await card.innerText();
	const asked = questions.filter(({ question }) => words.includes(plain(question.prompt)));
	expect(asked).toHaveLength(1);
	await learner.answer({ id: asked[0]!.id, kind: "question", question: asked[0]! }, true);
	await learner.press("Check");
	await opened.page.getByText("You saw the answer not long ago, so this counts as answered with help.").waitFor();
	expect((await opened.progress(key)).questions[asked[0]!.id]).toMatchObject({ right: false, helped: true, attempts: 2 });
	await opened.close();
});

// ---- From a link to a course ----

/** The change that the last unit of the course is about, and the project before it. */
const BEFORE = { ...RUNNABLE_NOTES, "src/search/rank.ts": RUNNABLE_NOTES["src/search/rank.ts"]!.replace("hits * 10", "hits * 5") };
/** GitHub with one small repository on it, that answers too few more questions for the past of it to be read. */
const onGitHub = () => madeGitHub("acme/jotter", { license: "MIT", description: "Short notes", left: 20, commits: [
	{ message: "Keep notes in one file", on: "2027-01-01T10:00:00Z", files: BEFORE },
	{ message: "Let the number of matches count for more", on: "2027-01-02T10:00:00Z", files: RUNNABLE_NOTES },
] });

/** The course that the worker should make of what `fetch` answers, made here. */
async function courseFrom(fetch: FetchLike, repo: Pick<LocatedRepo, "kind" | "owner" | "name">): Promise<{ course: CodebaseCourse; key: string }> {
	const { index, files } = await buildCodebaseIndex(createRepoSource(targetOf({ sha: "", subpath: "", ...repo }, { ref: null })!, { fetch }));
	const tour = buildTour(index, files);
	return { course: buildCourse(index, files, { tour, questions: buildQuestions(index, files, { tour }) }), key: repositoryKey(index.repo) };
}

/** Pastes a link on the first page, as somebody does who has never opened anything here, and waits until the repository is there. */
async function paste(link: string, forge: FetchLike, options: Partial<VisitOptions> = {}): Promise<CodebaseVisit> {
	const opened = await site.visit({ path: "/code/", at: MONDAY, forge, ...options });
	await opened.page.getByRole("textbox", { name: "A public repository on GitHub, Tangled or Radicle" }).fill(link);
	await opened.page.getByRole("button", { name: "Open", exact: true }).click();
	await opened.page.getByRole("button", { name: "Start the course" }).waitFor({ timeout: 60_000 });
	return opened;
}

test("a pasted link to GitHub becomes a course, and the next visit asks nobody for it", async () => {
	const { course, key } = await courseFrom(onGitHub().fetch, { kind: "github", owner: "acme", name: "jotter" });
	const hub = onGitHub();
	let opened = await paste("https://github.com/acme/jotter", hub.fetch);
	let learner = learnerOn(opened);
	expect(new URL(opened.page.url()).pathname).toBe("/code/acme/jotter");
	// Whose it is, which commit, and what files there are. The files themselves are not counted.
	expect(hub.since()).toMatchObject({ questions: 3, files: expect.arrayContaining(["src/cli.ts", "package.json"]) });

	await learner.press("Start the course");
	await learner.press("Start with unit 1");
	await learner.takeLesson(course.units[0]!.lessons[0]!);
	expect(Object.keys((await opened.progress(key)).course!.activities).sort()).toEqual(course.units[0]!.lessons[0]!.activities.map((step) => step.id).sort());
	// The last unit asks about something that really happened to this code, and the forge knows what.
	const { lesson, step } = courseLessons(course).flatMap(({ lesson }) => lesson.activities.flatMap((step) => step.kind === "change" ? [{ lesson, step }] : []))[0]!;
	await opened.page.goto(new URL(page({ lesson: lesson.id, step: step.id }), opened.page.url()).href);
	await opened.page.getByText("Let the number of matches count for more").waitFor();
	await learner.take(step);
	expect((await opened.progress(key)).course!.activities[step.id]).toMatchObject({ credit: 1 });
	expect(opened.problems).toEqual([]);

	hub.since();
	opened = await opened.later("/code/", MONDAY + HOUR);
	learner = learnerOn(opened);
	await opened.page.getByRole("region", { name: "Carry on" }).getByText(/^0 of \d+ units shown/).waitFor();
	await opened.page.getByRole("region", { name: "Carry on" }).getByRole("link", { name: /^acme\/jotter/ }).click();
	await opened.page.getByRole("button", { name: "Go on with the course" }).click();
	await opened.page.getByRole("navigation", { name: "The course" }).waitFor();
	expect(hub.since()).toMatchObject({ questions: 0, files: [] });
	expect(opened.problems).toEqual([]);
	await opened.close();
});

test("a pasted link to Tangled becomes a course too, from one download of its files", async () => {
	const replies = recorded("tangled-args");
	const [name, commits] = ["did:plc:fpp3tb3sxtikwyfxt3pi7gdl", "https://api.tangled.org/xrpc/org.tangled.temp.git.listCommitsByRef"];
	const asking = (ranges: string, limit: number) => `${commits}?repo=${encodeURIComponent(name)}&ranges=${ranges}&limit=${limit}`;
	const small = replies[asking("1cf93e0", 1)]!;
	const { course, key } = await courseFrom(replay(replies).fetch, { kind: "tangled", owner: "bomb.sh", name: "args" });
	expect(key).toBe(name);
	// The latest commits of this repository, as far as anybody asks here: one, which changed a line of its code.
	const { fetch, asked } = replay({ ...replies, [asking("0db73d473f4eb4a0464872103641335daad5d85c", 60)]: small, [asking("1cf93e05850b6011556d3ebd314f95b3fde2b913", 1)]: small });
	let opened = await paste("tangled.org/bomb.sh/args", fetch);
	const learner = learnerOn(opened);
	expect(new URL(opened.page.url()).pathname).toBe("/code/tangled.org/bomb.sh/args");
	expect(asked.filter((url) => url.includes("getArchive"))).toHaveLength(1);
	expect(asked.filter((url) => url.includes("getBlob"))).toEqual([]);

	await learner.press("Start the course");
	await learner.press("Start with unit 1");
	await learner.takeLesson(course.units[0]!.lessons[0]!);
	expect(Object.keys((await opened.progress(key)).course!.activities).sort()).toEqual(course.units[0]!.lessons[0]!.activities.map((step) => step.id).sort());
	const { lesson, step } = courseLessons(course).flatMap(({ lesson }) => lesson.activities.flatMap((step) => step.kind === "change" ? [{ lesson, step }] : []))[0]!;
	await opened.page.goto(new URL(`?${new URLSearchParams({ view: "course", lesson: lesson.id, step: step.id })}`, opened.page.url()).href);
	// It touched two of the three files with code, so there would be nothing to choose from, and nobody is held up by that.
	await opened.page.getByText("None of the latest changes is small enough to work out from its title.").waitFor();
	await learner.press(/^(?:Next|Finish the lesson)$/);
	expect((await opened.progress(key)).course!.activities[step.id]).toMatchObject({ kind: "exposure" });

	asked.length = 0;
	opened = await opened.later("/code/", MONDAY + HOUR);
	await opened.page.getByRole("region", { name: "Carry on" }).getByRole("link", { name: /^bomb\.sh\/args/ }).click();
	await opened.page.getByRole("button", { name: "Go on with the course" }).click();
	await opened.page.getByRole("navigation", { name: "The course" }).waitFor();
	// Its past could not be read the first time, so that is asked for again. The code is here.
	expect(asked.filter((url) => /getArchive|getBlob/.test(url))).toEqual([]);
	expect(opened.problems).toEqual([]);
	await opened.close();
});

test("a link to a commit shows the lines before and after it, from one reading of the files", async () => {
	const hub = onGitHub();
	const opened = await site.visit({ path: `/code/acme/jotter/commit/${hub.idOf(1)}`, at: MONDAY, forge: hub.fetch });
	await opened.page.getByRole("heading", { name: "Let the number of matches count for more", level: 1 }).waitFor({ timeout: 60_000 });
	await learnerOn(opened).press("Walk through it");
	await opened.page.getByText("hits * 5").first().waitFor();
	await opened.page.getByText("hits * 10").first().waitFor();
	const { questions, files } = hub.since();
	// The commit, whose repository it is and what files there are; then the pull request it came with.
	expect(files.sort()).toEqual([...new Set(files)].sort());
	expect(files).toContain("src/search/rank.ts");
	expect(questions).toBe(4);
	expect(opened.problems).toEqual([]);
	await opened.close();
});

test("a change that the course names is asked about without its forge, and its lines come once that answers", async () => {
	const { course: made } = kept.codebase.documents;
	const change = courseChange(kept.codebase.documents.index, { from: null, to: CHANGE.sha, title: "Rank newer notes first", files: [{ path: "src/search/rank.ts", additions: 1, deletions: 1 }] })!;
	const named = withChange(made!, change);
	const limited = { "https://api.github.com/rate_limit": outside["https://api.github.com/rate_limit"] };
	let isBack = false;
	const forge: FetchLike = async () => isBack ? Response.json(CHANGE) : Response.json({ message: "API rate limit exceeded" }, { status: 403, headers: { "x-ratelimit-remaining": "0" } });
	const opened = await visit(at(stepsOf("change")[0]!), { kept: [{ ...kept, codebase: { ...kept.codebase, documents: { ...kept.codebase.documents, course: named } } }], outside: limited, forge });
	await opened.page.getByText("Rank newer notes first").waitFor();
	await opened.page.locator(".cc-files li", { hasText: "rank.ts" }).getByRole("checkbox").check();
	await learnerOn(opened).press("Compare with what happened");
	expect(await opened.page.locator(".cb-verdict b").first().innerText()).toBe("Right.");
	await opened.page.getByText("The files that it touched are marked above. The lines that it changed could not be read.").waitFor();
	isBack = true;
	await learnerOn(opened).press("Try again");
	await opened.page.getByText("The latest one is usually what people are after.").waitFor();
	expect((await recordOf(opened)).activities[stepsOf("change")[0]!.step.id]).toMatchObject({ kind: "transfer", credit: 1, tries: 1 });
	expect(opened.problems).toEqual([]);
	await opened.close();
});
