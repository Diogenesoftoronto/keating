/** The course of a repository, taken in a real browser from its first page to its last question. */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import {
	buildCodebaseIndex, buildCourse, buildQuestions, buildTour, courseLessons, createMemorySource, lessonOfStop, passMark,
	type ArrangeActivity, type CheckedActivity, type CodeActivity, type CodebaseCourse, type CourseUnit, type QuestionQuote,
} from "../../../shared/codebase/index.js";
import { RUNNABLE_NOTES } from "../../../test/fixtures/codebase/runnable-notes";
import { repositoryKey } from "../keating/codebase/address";
import type { CourseRecord } from "../keating/codebase/course-progress";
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
		{ id: "story-told", kind: "account", title: "One file for every note", text: "Notes used to be spread over many files.", basis: "stated", quotes: [said("I keep losing track of which file a note is in.")], citation: null, change: { pull: 7 } },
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
		languages: index.stats.languages.map((share) => share.language), files: index.stats.analysedFiles, lines: index.stats.lines, stops: tour.stops.length, questions: questions.questions.length,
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
