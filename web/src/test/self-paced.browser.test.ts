/** Self-paced courses in a real browser: drafted by a scripted model, prepared, answered, and taken up again later. */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { buildCodebaseIndex, buildCourse, buildQuestions, buildTour, createMemorySource, type CodebaseCourse } from "../../../shared/codebase/index.js";
import { RUNNABLE_NOTES } from "../../../test/fixtures/codebase/runnable-notes";
import { repositoryKey } from "../keating/codebase/address";
import type { BrowserQuestionJudgement } from "../keating/judgement/browser-grading";
import type { ActivityMaterial, CourseEvidence, SelfPacedCourse } from "../keating/self-paced/contract";
import type { PrepJob } from "../keating/self-paced/jobs";
import { isKeyed } from "../keating/self-paced/questions";
import { openCodebaseSite, type CodebaseSite, type CodebaseVisit, type Kept, type Scripted, type StoredCourse, type VisitOptions } from "./fixtures/codebase-page";
import { CourseLearner } from "./fixtures/course-learner";
import { HOUR, judged, materialFor, PLAN, selfPacedCourse, T0 } from "./fixtures/self-paced";
import before from "./fixtures/self-paced-before.json";

setDefaultTimeout(120_000);

let site: CodebaseSite;
let kept: Kept;
let repositoryCourse: CodebaseCourse;
let key: string;

beforeAll(async () => {
	const memory = createMemorySource({ files: RUNNABLE_NOTES, name: "jotter", committedAt: "2027-01-01T10:00:00Z" });
	const { index, files } = await buildCodebaseIndex({ ...memory, describe: async () => ({ ...await memory.describe(), kind: "github" as const, owner: "acme", defaultBranch: "main" }) });
	const tour = buildTour(index, files);
	const questions = buildQuestions(index, files, { tour });
	repositoryCourse = buildCourse(index, files, { tour, questions });
	key = repositoryKey(index.repo);
	kept = {
		texts: Object.fromEntries(files),
		codebase: {
			key, repo: index.repo, ref: null, defaultBranch: "main", description: "Short notes", origin: "indexed", languages: ["TypeScript"], files: index.stats.analysedFiles, lines: index.stats.lines,
			stops: tour.stops.length, questions: questions.questions.length, savedAt: T0, openedAt: T0, checkedAt: T0, documents: { index, tour, questions, course: repositoryCourse, updates: [], blobs: {} },
		},
	};
	site = await openCodebaseSite();
});
afterAll(() => site?.close());

const visit = (path: string, options: Partial<VisitOptions> = {}) => site.visit({ path, at: T0, ...options });
const region = ({ page }: CodebaseVisit, name: string | RegExp) => page.getByRole("region", { name, exact: typeof name === "string" });
/** One activity of the plan, and the button that opens or closes it. */
const activity = ({ page }: CodebaseVisit, id: string) => page.locator("li.self-paced__activity", { has: page.locator(`#activity-${id}`) });
const toggle = (visit: CodebaseVisit, id: string, name: RegExp) => activity(visit, id).getByRole("button", { name }).click();
const press = ({ page }: CodebaseVisit, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" }).first().click();
const only = async (visit: CodebaseVisit): Promise<StoredCourse> => (await visit.courses())[0]!;

const written = (about: string, exercise?: object) => JSON.stringify({
	explanation: `Notes on ${about}.`,
	questions: [
		{ kind: "multiple_choice", prompt: `${about}: why divide by the root of d_k?`, choices: ["Large scores flatten softmax", "It sorts the keys", "It saves memory"], answer: "Large scores flatten softmax", explanation: "There the gradient is tiny.", hint: "Think of softmax." },
		{ kind: "ordering", prompt: `${about}: put the steps in order.`, items: ["Multiply queries and keys", "Divide by the root of d_k", "Take the softmax"], explanation: "Scaling comes before softmax.", hint: "Softmax is late." },
		{ kind: "open", prompt: `${about}: say it in your own words.`, rubric: "Names large scores and small gradients.", hint: "" },
	],
	components: exercise ? [exercise] : [],
});
const EXERCISE = {
	type: "coding-challenge", title: "Equal weights", prompt: "Return the same weight for every score, so that they add up to 1.", language: "javascript", entrypoint: "weights",
	starterCode: "function weights(scores) {\n  return scores;\n}", solution: "function weights(scores) {\n  return scores.map(() => 1 / scores.length);\n}",
	tests: [{ label: "Two", args: [[3, 3]], expected: [0.5, 0.5] }, { label: "One", args: [[7]], expected: [1] }, { label: "None", args: [[]], expected: [] }],
};
const tutor: Scripted = ({ systemPrompt, asked }) => systemPrompt.startsWith("You design") ? JSON.stringify(PLAN)
	: written(PLAN.activities.find(({ title }) => asked.includes(`Activity: ${title}`))!.id, asked.includes("Activity: Compute a small example") ? EXERCISE : undefined);

/** Answers a question of the open activity on its own controls. */
async function answer(visit: CodebaseVisit, heading: string, question: ActivityMaterial["questions"][number], right: boolean, says: string) {
	const place = region(visit, heading);
	await new CourseLearner(place).answerQuestion(question, right);
	await place.getByRole("button", { name: "Check", exact: true }).click();
	await place.locator(".cb-verdict b", { hasText: says }).waitFor();
	return place;
}
const fits = async ({ page }: CodebaseVisit) => {
	const { width, content } = await page.evaluate(() => ({ width: innerWidth, content: document.documentElement.scrollWidth }));
	expect(content).toBeLessThanOrEqual(width);
};

test.concurrent("a topic becomes a course, and only work without help completes it", async () => {
	let opened = await visit("/learn", { model: tutor, viewport: { width: 390, height: 844 } });
	const { page, problems } = opened;
	await page.getByLabel("Paper, topic or repository").fill("Attention");
	await press(opened, "Draft a plan");
	await page.getByRole("heading", { name: "Review this plan" }).waitFor();
	await press(opened, "Approve and start preparing");
	await page.getByText("All 4 activities are prepared.").waitFor({ timeout: 30_000 });
	const { course, materials } = await only(opened);
	const questions = (id: string) => materials.find(({ activityId }) => activityId === id)!.questions;
	expect(materials.map(({ activityId, components }) => [activityId, components?.length ?? 0]).sort()).toEqual([["apply", 0], ["idea", 0], ["practice", 1], ["recall", 0]]);
	await fits(opened);

	await press(opened, "Continue");
	await page.getByText("Notes on idea.").waitFor();
	await press(opened, "Mark as read");
	await press(opened, /^Next: Compute a small example/);
	const [choice, order] = questions("practice");
	// A wrong answer is shown with the right one, so giving that back counts as help.
	const first = await answer(opened, "Question 1", choice!, false, "Not quite.");
	await first.getByText("There the gradient is tiny.").waitFor();
	await first.getByRole("button", { name: "Answer it again" }).click();
	await answer(opened, "Question 1", choice!, true, "Right.");
	await answer(opened, "Question 2", order!, true, "Right.");
	await fits(opened);
	expect((await only(opened)).evidence.map(({ kind, verdict }) => [kind, verdict])).toEqual([["exposure", undefined], ["independent", "not-met"], ["assisted", "met"], ["independent", "met"]]);
	expect(await activity(opened, "practice").getAttribute("data-state")).toBe("available");

	// The exercise is settled by its tests, however often it is tried.
	const editor = page.getByRole("textbox", { name: "Your JavaScript solution" });
	await press(opened, "Run tests");
	await page.getByText("0 / 3 sample tests passed").or(page.getByText("1 / 3 sample tests passed")).waitFor();
	await editor.fill(EXERCISE.solution);
	await press(opened, "Run tests");
	await page.getByText("You solved this.").waitFor();
	await page.getByRole("button", { name: /^Next: Attention over a new sequence/ }).waitFor();
	expect(await activity(opened, "practice").getAttribute("data-state")).toBe("done");
	expect(await activity(opened, "recall").getAttribute("data-state")).toBe("waiting");

	opened = await opened.later(`/learn/${course.id}`, T0 + 26 * HOUR);
	await toggle(opened, "recall", /^Open/);
	for (const [at, question] of questions("recall").filter(isKeyed).entries()) await answer(opened, `Question ${at + 1}`, question, true, "Right.");
	await toggle(opened, "apply", /^Open/);
	for (const [at, question] of questions("apply").filter(isKeyed).entries()) await answer(opened, `Question ${at + 1}`, question, true, "Right.");
	await opened.page.getByRole("heading", { name: "Course complete" }).waitFor();
	const after = await only(opened);
	expect(after.course.status).toBe("completed");
	expect(after.evidence.slice(-4).map(({ kind, verdict, by }) => [kind, verdict, by])).toEqual([["recall", "met", "key"], ["recall", "met", "key"], ["transfer", "met", "key"], ["transfer", "met", "key"]]);
	expect(problems).toEqual([]);
	await opened.close();
});

test.concurrent("notes that were opened make the answers after them answers with help", async () => {
	const opened = await visit("/learn/c1", { learning: [underWay()] });
	await toggle(opened, "practice", /^Open/);
	await press(opened, "Show the notes");
	await opened.page.getByText("An explanation.").waitFor();
	const place = await answer(opened, "Question 1", underWay().materials[1]!.questions[0]!, true, "Right.");
	await place.getByText("so this counts as answered with help").waitFor();
	expect((await only(opened)).evidence.at(-1)).toMatchObject({ kind: "assisted", verdict: "met", help: { materialVisible: true } });
	await opened.close();
});

test.concurrent("notes that are opened again count, although their work is done", async () => {
	const answered = (at: number) => ({ id: `answer-${at}`, courseId: "c1", activityId: "practice", kind: "independent" as const, at: T0 + at, verdict: "met" as const, by: "key" as const, questionId: `q${at}` });
	const opened = await visit("/learn/c1", { learning: [{ ...underWay(), materials: ["idea", "practice", "recall"].map((id) => materialFor(id)), evidence: [...underWay().evidence, answered(1), answered(2)] }], at: T0 + 26 * HOUR });
	await toggle(opened, "idea", /^Review/);
	await opened.page.getByText("An explanation.").waitFor();
	await toggle(opened, "recall", /^Open/);
	await opened.page.getByText("You saw the notes not long ago").first().waitFor();
	expect((await only(opened)).evidence.at(-1)).toMatchObject({ activityId: "idea", kind: "exposure" });
	await opened.close();
});

// ---- Answers in words ----

const SUBMITTED = "weights 0.5 and 0.5";
const NEWER = "weights 0.5 and 0.5, because the keys match";
const DRAFT = "keating:self-paced-answer:c1:";
/** The course with its first activity read and every activity prepared. */
const underWay = (): StoredCourse => ({
	course: selfPacedCourse(), jobs: [], materials: ["idea", "practice"].map((id) => materialFor(id)),
	evidence: [{ id: "read", courseId: "c1", activityId: "idea", kind: "exposure", at: T0 }],
});
const field = ({ page }: CodebaseVisit) => page.getByRole("textbox", { name: "Your answer" });

/** Submits an answer that takes long to read, closes the activity, opens it again and goes on writing. Then the reading ends. */
async function writeOnWhileItIsRead(end: (reading: PromiseWithResolvers<BrowserQuestionJudgement>, id: string) => void) {
	const asked = Promise.withResolvers<string>();
	const reading = Promise.withResolvers<BrowserQuestionJudgement>();
	const opened = await visit("/learn/c1", { learning: [underWay()], judge: ({ id }) => { asked.resolve(id); return reading.promise; } });
	await toggle(opened, "practice", /^Open/);
	await field(opened).fill(SUBMITTED);
	await press(opened, "Submit answer");
	const id = await asked.promise;
	// The answer is safe, so the field is free for the next one.
	expect(await field(opened).inputValue()).toBe("");
	expect((await only(opened)).evidence.at(-1)).toMatchObject({ id, answer: SUBMITTED });
	await toggle(opened, "practice", /^Close/);
	await field(opened).waitFor({ state: "detached" });
	await toggle(opened, "practice", /^Open/);
	await field(opened).fill(NEWER);
	end(reading, id);
	return opened;
}
const stays = async (opened: CodebaseVisit) => {
	expect(await field(opened).inputValue()).toBe(NEWER);
	expect(await opened.page.evaluate((start: string) => Object.entries(sessionStorage).filter(([key]) => key.startsWith(start)).map(([, value]) => value), DRAFT)).toEqual([NEWER]);
	await opened.page.reload();
	await toggle(opened, "practice", /^Open/);
	expect(await field(opened).inputValue()).toBe(NEWER);
};

test.concurrent("what is written while an answer is being read stays, when the reading ends well", async () => {
	const opened = await writeOnWhileItIsRead((reading, id) => reading.resolve(judged(id, 1, true)));
	await opened.page.getByRole("list", { name: "Your answers" }).getByText("Correct", { exact: true }).waitFor();
	expect((await only(opened)).evidence.at(-1)).toMatchObject({ verdict: "met", by: "model" });
	await stays(opened);
	await opened.close();
});

test.concurrent("and when it fails, the saved answer can be read later", async () => {
	const opened = await writeOnWhileItIsRead((reading) => reading.reject(new Error("The judge went away.")));
	await opened.page.getByRole("button", { name: "Have it read" }).waitFor();
	expect((await only(opened)).evidence.at(-1)!.verdict).toBeUndefined();
	await stays(opened);
	await opened.close();
});

test.concurrent("an answer that cannot be saved stays where it was written", async () => {
	const { materials: [, practice], ...rest } = underWay();
	const opened = await visit("/learn/c1", { learning: [{ ...rest, materials: [practice!] }] });
	const { page } = opened;
	await toggle(opened, "practice", /^Open/);
	await page.evaluate(() => {
		const { put } = IDBObjectStore.prototype;
		IDBObjectStore.prototype.put = () => { throw new DOMException("The quota has been exceeded.", "QuotaExceededError"); };
		Object.assign(window, { makeRoom: () => { IDBObjectStore.prototype.put = put; } });
	});
	await field(opened).fill(SUBMITTED);
	await press(opened, "Submit answer");
	await region(opened, "Question 3").getByText("Your answer could not be saved. It is still here, so try again.").waitFor();
	expect(await field(opened).inputValue()).toBe(SUBMITTED);
	const first = region(opened, "Question 1");
	await new CourseLearner(first).answerQuestion(practice!.questions[0]!, true);
	await first.getByRole("button", { name: "Check", exact: true }).click();
	await first.getByText("Your answer could not be saved. It is still here, so try again.").waitFor();

	await page.evaluate(() => { (window as unknown as { makeRoom(): void }).makeRoom(); });
	await first.getByRole("button", { name: "Check", exact: true }).click();
	await first.getByText("Right.").waitFor();
	await press(opened, "Submit answer");
	await page.getByRole("list", { name: "Your answers" }).getByText(SUBMITTED).waitFor();
	expect(await field(opened).inputValue()).toBe("");
	expect((await only(opened)).evidence.slice(1).map(({ answer }) => answer)).toEqual(["Large scores push softmax into flat regions", SUBMITTED]);
	await opened.close();
});

test.concurrent("a reading that failed can be asked for again, and an estimate is shown as one", async () => {
	let isBack = false;
	const opened = await visit("/learn/c1", { learning: [underWay()], judge: ({ id }) => {
		if (!isBack) throw new Error("socket hang up");
		return judged(id, 1, false);
	} });
	const { page } = opened;
	await toggle(opened, "practice", /^Open/);
	await field(opened).fill(SUBMITTED);
	await press(opened, "Submit answer");
	await page.getByText("Your answer is saved, but it could not be read.").waitFor();
	expect(await page.getByText("socket hang up").count()).toBe(0);
	isBack = true;
	await press(opened, "Have it read");
	await page.getByText("A model read this and thinks it is right.").waitFor();
	// It settles nothing, so the learner is still asked how theirs compares.
	expect((await only(opened)).evidence.at(-1)!.verdict).toBeUndefined();
	await page.getByRole("button", { name: "It says all of this" }).waitFor();
	expect(await activity(opened, "practice").getAttribute("data-state")).toBe("available");
	await opened.close();
});

test.concurrent("where no model reads answers, the learner holds theirs against what a good one contains", async () => {
	const opened = await visit("/learn/c1", { learning: [underWay()] });
	const { page, problems } = opened;
	await toggle(opened, "practice", /^Open/);
	expect(await page.getByText("Mentions large dot products and small gradients.").count()).toBe(0);
	await field(opened).fill("Large keys give large scores.");
	await page.keyboard.press("Control+Enter");
	await page.getByText("No model here can read answers. Compare it yourself.").waitFor();
	await page.getByText("Mentions large dot products and small gradients.").waitFor();
	await press(opened, "It says some of this");
	await page.getByText("You found part of it").waitFor();
	expect((await only(opened)).evidence.at(-1)).toMatchObject({ verdict: "partly", by: "learner", kind: "assisted" });
	expect(problems).toEqual([]);
	await opened.close();
});

// ---- Courses from before ----

test.concurrent("a course from before questions had keys opens as it was left, and gets questions that can complete it", async () => {
	const old: StoredCourse = { course: before.course as SelfPacedCourse, materials: before.materials as ActivityMaterial[], evidence: before.evidence as CourseEvidence[], jobs: before.jobs as PrepJob[] };
	const opened = await visit(`/learn/${old.course.id}`, { learning: [old], at: T0 + 3 * HOUR, model: tutor });
	const { page, problems } = opened;
	await page.getByText("2 of 5 activities done").waitFor();
	await page.getByText("All 5 activities are prepared.").waitFor();
	expect(await Promise.all(old.course.activities.map(({ id }) => activity(opened, id).getAttribute("data-state")))).toEqual(before.then.map(({ state }) => state));
	await toggle(opened, "practice", /^Review/);
	await page.getByText("Large scores flatten softmax").waitFor();
	await page.getByText("That is partly.").waitFor();
	expect(await only(opened)).toMatchObject({ materials: old.materials });

	await toggle(opened, "apply", /^Open/);
	await page.getByText("These questions are from before Keating could settle answers by a key.").waitFor();
	await press(opened, "Ask other questions");
	await region(opened, "Question 2").getByText("put the steps in order").waitFor();
	const fresh = (await only(opened)).materials.find(({ activityId }) => activityId === "apply")!;
	for (const [at, question] of fresh.questions.filter(isKeyed).entries()) await answer(opened, `Question ${at + 1}`, question, true, "Right.");
	await page.getByRole("heading", { name: "Course complete" }).waitFor();
	expect(problems).toEqual([]);
	await opened.close();
});

// ---- Repositories ----

test.concurrent("a link to a repository opens its course, which is then listed with what comes next", async () => {
	const opened = await visit("/learn", { kept: [kept] });
	const { page, problems } = opened;
	await page.getByText("Nothing on the desk yet.").waitFor();
	await page.getByLabel("Paper, topic or repository").fill("https://github.com/Acme/jotter");
	await page.getByText("is a repository").waitFor();
	await press(opened, "Open its course");
	await page.waitForURL((url: URL) => url.pathname.toLowerCase() === "/code/acme/jotter" && url.searchParams.get("view") === "course");
	await press(opened, "Start with unit 1");
	const [lesson] = repositoryCourse.units[0]!.lessons;
	await page.getByText(`Step 1 of ${lesson!.activities.length}`).first().waitFor();
	const listed = async () => {
		await page.goto(new URL("/learn", page.url()).href);
		await page.getByRole("heading", { name: "Your courses" }).waitFor();
	};
	// Having looked at a course is not having begun it.
	await listed();
	await page.getByText("Nothing on the desk yet.").waitFor();
	await page.goBack();
	await new CourseLearner(page).take(lesson!.activities[0]!);
	await page.getByText(`Step 2 of ${lesson!.activities.length}`).first().waitFor();

	await listed();
	const row = page.getByRole("listitem").filter({ hasText: "acme/jotter" });
	await row.getByText("Go on where you were").waitFor();
	await row.getByRole("link", { name: /^Go on: acme\/jotter/ }).click();
	await page.waitForURL((url: URL) => url.searchParams.get("lesson") === lesson!.id);
	expect(problems).toEqual([]);
	await opened.close();
});

test.concurrent("a goal in a repository gets a course from its code, whose answers its own practice knows", async () => {
	const requests: string[] = [];
	const quoted = kept.texts["src/search/rank.ts"]!.split("\n").slice(12, 17).join("\n");
	const model: Scripted = ({ systemPrompt, asked }) => {
		requests.push(asked);
		if (systemPrompt.startsWith("You design")) return JSON.stringify({ ...PLAN, activities: PLAN.activities.map((one) => ({ ...one, source: { label: "src/search/rank.ts" } })) });
		return JSON.stringify({ ...JSON.parse(written("the ranking")), explanation: `Notes are ranked here:\n\n\`\`\`ts\n${quoted}\n\`\`\`\n\nMade up:\n\n\`\`\`ts\nconst nowhereInThere = rankNothing(42);\n\`\`\``, from: ["p1"] });
	};
	const opened = await visit("/learn", { kept: [kept], model });
	const { page, problems } = opened;
	await page.getByLabel("Paper, topic or repository").fill("https://github.com/acme/jotter");
	await page.getByLabel("What do you want to be able to do?").fill("Change how notes are ranked.");
	await press(opened, "Draft a plan");
	await page.getByRole("heading", { name: "Review this plan" }).waitFor();
	expect(requests[0]).toContain("src/search/rank.ts");
	await press(opened, "Approve and start preparing");
	await page.getByText("All 4 activities are prepared.").waitFor({ timeout: 30_000 });
	const { course, materials } = await only(opened);
	expect(course.source).toMatchObject({ kind: "repository", title: "acme/jotter", repository: { key } });

	await press(opened, "Continue");
	await page.getByText("It is not in the repository.").waitFor();
	const origin = page.locator(".sp-origin a").first();
	expect(await origin.innerText()).toBe("src/search/rank.ts:13-17");
	await press(opened, "Mark as read");
	await press(opened, /^Next: Compute a small example/);
	const bank = materials.find(({ activityId }) => activityId === "practice")!.questions.filter(({ about }) => about);
	expect(bank.length).toBeGreaterThan(0);
	for (const [at, question] of bank.entries()) {
		const place = region(opened, `Question ${at + 1}`);
		await new CourseLearner(place).answer({ kind: "question", id: question.id, question: { ...question.about!, question } } as Parameters<CourseLearner["answer"]>[0], true);
		await place.getByRole("button", { name: "Check", exact: true }).click();
		await place.getByText("Right.").first().waitFor();
	}
	// An answer is on screen a moment before the repository has heard of it.
	const heard = async () => Object.keys((await opened.progress(key))?.questions ?? {}).length;
	for (let tries = 0; tries < 50 && await heard() < bank.length; tries += 1) await page.waitForTimeout(100);
	const { questions } = await opened.progress(key);
	for (const { id } of bank) expect(questions[id], id).toMatchObject({ attempts: 1, right: true });
	expect(problems).toEqual([]);
	await opened.close();
});
