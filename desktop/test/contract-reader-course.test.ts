/** The course and practice as the reader hands them to the desktop apps (`contract/reader/course.ts`, `learn.ts`, `practice.ts`), worked through by a learner whose answers are known. */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { CheckedActivity, CodebaseCourse } from "../../shared/codebase/index.js";
import { rightAnswer } from "../../shared/codebase/course-answers.js";
import type { UiQuestion } from "../../packages/learner-contracts/src/ui.js";
import { NOTES } from "../../test/fixtures/codebase/notes-repository";
import { bundleReader } from "../scripts/build-reader.mjs";
import { ready, serveForge, startReader, type App } from "./support/reader-app";

setDefaultTimeout(60_000);
const HOUR = 3_600_000;
let place: string;
let app: App;
let key: string;
let course: CodebaseCourse;
let blank: any;

beforeAll(async () => {
	place = await realpath(await mkdtemp(join(tmpdir(), "keating-course-")));
	await serveForge(place, "offline");
	for (const [path, text] of Object.entries(NOTES)) { await mkdir(dirname(join(place, "jotter", path)), { recursive: true }); await writeFile(join(place, "jotter", path), text); }
	app = startReader(await bundleReader(join(place, "reader")), place);
	await app.request("code.begin", { directory: join(place, "shelf"), ready, views: ["overview", "course", "practice", "files"] });
	const about = await app.request("code.open", { folder: join(place, "jotter") });
	({ key, emptyProgress: blank } = about);
	await app.request("code.story", { key });
	course = await app.request("code.document", { key, name: "course" });
});
afterAll(async () => { app.kill(); await app.exit; await rm(place, { recursive: true, force: true }); });

const page = (at: string, progress = blank) => app.request("code.course", { key, at, progress });
const did = async (progress: any, deed: object) => { const learnt = await app.request("code.did", { key, progress, course: deed }); return { ...learnt, progress: learnt.progress ?? progress }; };
/** What stands behind the scheme of an address. */
const tail = (go: string) => go.slice(go.indexOf(":") + 1);
/** Every time in the record, so many hours earlier. */
const rested = (progress: any, hours: number): any => JSON.parse(JSON.stringify(progress), (name, value) => (["at", "endedAt", "answeredAt", "startedAt", "dueAt"].includes(name) && typeof value === "number" ? value - hours * HOUR : value));

function responseTo(question: UiQuestion): object {
	const { id: questionId, kind } = question;
	if (kind === "ordering") return { questionId, type: "order", items: question.correctAnswers };
	if (kind === "matching") return { questionId, type: "rows", rows: question.items!.map((item, at) => ({ item, optionId: question.correctMatches![at] })) };
	if (kind === "multi_select") return { questionId, type: "choice", optionIds: question.correctAnswers };
	return { questionId, type: "choice", optionIds: [question.correctAnswer] };
}
const answerTo = (activity: CheckedActivity): object => activity.kind === "question" ? { kind: "question", response: responseTo(activity.question.question) } : rightAnswer(activity);
const [first] = [0];

describe("the course of a codebase, for the desktop apps", () => {
	test("starts with what one will be able to do, and leads to the first lesson", async () => {
		const { at, page: overview, rail, sight } = await page("");
		expect(at).toBe("course:");
		expect(overview).toMatchObject({ t: "overview", eyebrow: expect.stringMatching(/^A course in 4 units · /), next: { eyebrow: "Start here", label: "Start with unit 1", go: expect.stringMatching(/^course:lesson\//) } });
		expect(overview.units).toHaveLength(course.units.length);
		expect(overview.units[first]).toMatchObject({ n: 1, name: course.units[0]!.title, note: expect.stringContaining("Not shown yet"), check: `course:check/${course.units[0]!.id}` });
		expect(overview.how).toHaveLength(5);
		expect(rail).toMatchObject({ words: "0 of 4 units shown", shown: 0, units: 4 });
		expect(sight.course.shown).toContain("0 of 4 units shown");
		// An address of the web app that leads nowhere any more opens the overview.
		expect((await page("unit/gone")).at).toBe("course:");
	});

	test("opens a unit with its lessons, its steps and its checkpoint", async () => {
		const [unit] = course.units;
		const { page: shown, rail } = await page(`unit/${unit!.id}`);
		expect(shown).toMatchObject({ t: "unit", lede: expect.stringMatching(/^You will be able to /), panel: { title: "The checkpoint", label: "Begin", begin: unit!.id, aside: expect.stringContaining("Know this part already?") } });
		expect(shown.lessons.map(({ marks }: any) => marks.length)).toEqual(unit!.lessons.map(({ activities }) => activities.length));
		expect(rail.rows.filter(({ level }: any) => level === 1)).toHaveLength(unit!.lessons.length + 1);
	});

	test("walks through every lesson: each step is asked, judged, told with its lines, and written down", async () => {
		let progress = blank;
		const kinds = new Set<string>();
		for (const unit of course.units) for (const lesson of unit.lessons) for (const [position, activity] of lesson.activities.entries()) {
			kinds.add(activity.kind);
			const { at, place: here, page: step, asks } = await page(`lesson/${lesson.id}/${activity.id}`, progress);
			expect(at).toBe(`course:lesson/${encodeURIComponent(lesson.id)}/${encodeURIComponent(activity.id)}`);
			expect(step).toMatchObject({ t: "step", id: activity.id, task: { t: activity.kind }, next: { label: position === lesson.activities.length - 1 ? "Finish the lesson" : "Next" } });
			expect(asks).toBe(activity.id);
			({ progress } = await did(progress, { did: "place", ...here }));
			expect(progress.course.last).toEqual({ lesson: lesson.id, step: activity.id });
			// Nothing on the page gives the answer away.
			if (activity.kind === "question") expect(step.task.question.explanation).toBeUndefined();
			if (activity.kind === "arrange") expect(step.task.order).toBeUndefined();
			if (activity.kind === "impact") expect(JSON.stringify(step.task.files)).not.toContain("use");
			if (activity.kind === "read" || activity.kind === "account" || activity.kind === "cards") {
				({ progress } = await did(progress, { did: "read", step: activity.id }));
				expect(progress.course.activities[activity.id]).toMatchObject({ kind: "exposure", tries: 1 });
				if (activity.kind === "read" && activity.stopId) expect(progress.stops[activity.stopId]).toBeNumber();
				continue;
			}
			if (activity.kind === "explain") {
				const learnt = await did(progress, { did: "explain", step: activity.id, words: "It reads them, sorts them and prints them.", covered: activity.points.length });
				({ progress } = learnt);
				expect(progress.course.activities[activity.id]).toMatchObject({ kind: "assisted", credit: 1 });
				expect(learnt.records.check).toMatchObject({ grading: "pending", assisted: true });
				continue;
			}
			if (activity.kind === "change" || activity.kind === "try") {
				({ progress } = await did(progress, { did: "work", step: activity.id, credit: 0.5, words: "a.ts" }));
				expect(progress.course.activities[activity.id]).toMatchObject({ kind: unit.kind === "change" ? "transfer" : "independent", credit: 0.5 });
				continue;
			}
			const learnt = await did(progress, activity.kind === "trace" ? { did: "answer", step: activity.id, choices: activity.steps.map(({ answer }) => answer) } : { did: "answer", step: activity.id, answer: answerTo(activity), help: { hintShown: activity.kind === "impact", materialVisible: false } });
			({ progress } = learnt);
			const isHelped = activity.kind === "impact";
			expect(learnt.told).toMatchObject({ credit: 1, result: "right", says: "Right.", ...(isHelped ? { aside: expect.stringContaining("this counts as answered with help") } : {}) });
			expect(progress.course.activities[activity.id]).toMatchObject({ kind: isHelped ? "assisted" : unit.kind === "change" ? "transfer" : "independent", credit: 1, tries: 1 });
			expect(learnt.records.check).toMatchObject({ topic: "local/jotter", score: 1, grading: "auto", ...(isHelped ? { assisted: true } : {}) });
			// The question goes to the shelf of what is asked again, too.
			if (activity.kind === "question") expect(progress.questions[activity.id]).toMatchObject({ attempts: 1, right: true });
			// It stands there with its answer when one comes back on the same day, and is asked again on another.
			expect((await page(`lesson/${lesson.id}/${activity.id}`, progress)).page).toMatchObject({ done: true, before: { says: activity.kind === "question" ? "Right." : "You had this right." } });
			const later = (await page(`lesson/${lesson.id}/${activity.id}`, rested(progress, 13))).page;
			expect(later).toMatchObject({ rested: expect.stringMatching(/^You answered this .+ and had it right\. Try it again from memory, or$/) });
			expect(later.before).toBeUndefined();
		}
		expect([...kinds].sort()).toEqual(["arrange", "cards", "change", "explain", "impact", "question", "read", "trace", "wire"]);
		const [lesson] = course.units[0]!.lessons;
		const { page: end } = await page(`lesson/${lesson!.id}/end`, progress);
		expect(end).toMatchObject({ t: "end", text: expect.stringContaining("The checkpoint decides."), after: { go: expect.any(String) } });
		// Seeing everything shows nothing yet.
		expect((await app.request("code.standing", { key, progress })).shown).toBe(0);
		expect((await page("", progress)).page.next).toMatchObject({ eyebrow: "Time to show it" });
	});

	test("says what was wrong, with the marks on each part, and takes it to the tutor", async () => {
		const all = course.units.flatMap(({ lessons }) => lessons.flatMap(({ activities }) => activities));
		const wire = all.find((one) => one.kind === "wire")!;
		const impact = all.find((one) => one.kind === "impact")!;
		if (wire.kind !== "wire" || impact.kind !== "impact") throw new Error("The course has both.");
		const [missing] = wire.missing;
		const drawn = await did(blank, { did: "answer", step: wire.id, answer: { kind: "wire", arrows: [{ from: missing!.to, to: missing!.from }] } });
		expect(drawn.told).toMatchObject({ result: "wrong", arrows: expect.arrayContaining([expect.objectContaining({ look: "wrong", says: "there is no such arrow" }), expect.objectContaining({ look: "missed", go: expect.stringMatching(/^code:/) })]) });
		expect(drawn.told.ask).toEqual([expect.stringMatching(/^lines:/), expect.stringMatching(/^ask:/)]);
		const [out] = impact.candidates.filter(({ use }) => !use);
		const chosen = await did(blank, { did: "answer", step: impact.id, answer: { kind: "impact", paths: [out!.path] } });
		expect(chosen.told.files).toHaveLength(impact.candidates.length);
		expect(chosen.told.files.find(({ path }: any) => path === out!.path)).toMatchObject({ result: "wrong", says: "You chose this one, and it does not." });
		const skipped = await did(blank, { did: "answer", step: wire.id });
		expect(skipped).toMatchObject({ told: { says: "Here is the answer.", glyph: "bulb" }, records: { check: { answer: "I don't know", score: 0 } } });
	});

	test("asks a checkpoint with nothing that helps, and shows a unit when enough of it was right", async () => {
		const [unit] = course.units;
		let { progress } = await did(blank, { did: "begin", unit: unit!.id });
		const [sitting] = progress.course.sittings[unit!.id];
		const set = unit!.checkpoint.find(({ id }) => id === sitting.set)!;
		const words: Record<string, string> = {};
		let last: any;
		for (const [position, activity] of set.activities.entries()) {
			const asked = await page(`check/${unit!.id}`, progress);
			expect(asked.rail).toBeUndefined();
			expect(asked.page).toMatchObject({ t: "asked", id: activity.id, where: `Question ${position + 1} of ${set.activities.length}`, label: position === set.activities.length - 1 ? "Answer and finish" : "Answer and go on" });
			expect(JSON.stringify(asked.page.task)).not.toContain('"hint"');
			last = await did(progress, { did: "check", unit: unit!.id, id: activity.id, answer: answerTo(activity), words });
			// Nothing is said about an answer until the last one.
			expect(last.told).toBeUndefined();
			words[activity.id] = last.words;
			expect(last.ended).toBe(position === set.activities.length - 1);
			// The same answer once more, from another window, counts once.
			expect((await did(last.progress, { did: "check", unit: unit!.id, id: activity.id, answer: answerTo(activity) })).progress).toEqual(last.progress);
			({ progress } = last);
		}
		expect(last.records.quiz).toMatchObject({ topic: "local/jotter", score: set.activities.length, totalQuestions: set.activities.length });
		expect(Object.keys(last.records.quiz.answers)).toHaveLength(set.activities.length);
		const { at, page: results, rail } = await page(`check/${unit!.id}/result`, progress);
		expect(at).toBe(`course:check/${unit!.id}/result`);
		expect(results).toMatchObject({ t: "results", title: `Shown: ${set.activities.length} of ${set.activities.length} right` });
		expect(results.rows.every(({ told }: any) => JSON.stringify(told).includes("code:"))).toBe(true);
		expect(rail.words).toBe("1 of 4 units shown");
		expect(await app.request("code.standing", { key, progress })).toMatchObject({ shown: 1, units: 4 });
		// It is asked again on another day, from memory, and not before.
		expect((await page(`check/${unit!.id}`, progress)).page.panel).toMatchObject({ title: "Shown", text: expect.stringContaining("It is asked again") });
		expect((await did(progress, { did: "begin", unit: unit!.id })).progress).toBe(progress);
		const later = rested(progress, 13);
		expect((await page(`check/${unit!.id}`, later)).page.panel).toMatchObject({ title: "Is it still there?", label: "Answer from memory", begin: unit!.id });
		const again = await did(later, { did: "begin", unit: unit!.id });
		expect(again.progress.course.sittings[unit!.id].at(-1)).toMatchObject({ purpose: "recall", credits: {} });
	});

	test("turns a checkpoint into practice when something was looked up, and says so", async () => {
		const [unit] = course.units;
		const begun = await did(blank, { did: "begin", unit: unit!.id });
		const { progress } = await app.request("code.did", { key, progress: begun.progress, lookedUp: true });
		expect(progress.course.sittings[unit!.id][0].helped).toBe(true);
		expect((await page(`check/${unit!.id}`, progress)).page.warning).toContain("so this one is practice now");
		// Once is enough.
		expect((await app.request("code.did", { key, progress, lookedUp: true })).progress).toBeUndefined();
	});

	test("practises: a round, a question, its answer, and the day it comes back", async () => {
		const begin = await app.request("code.practice", { key, progress: blank });
		expect(begin).toMatchObject({ hasRead: false, isEmpty: false, label: expect.stringMatching(/^Start \d questions?$/), note: expect.stringContaining("not asked yet"), soFar: [] });
		const { questions } = await app.request("code.round", { key, progress: blank, about: {} });
		expect(questions.length).toBeGreaterThan(1);
		const reserved = new Set(course.units.flatMap(({ checkpoint }) => checkpoint.flatMap(({ activities }) => activities.map(({ id }) => id))));
		expect(questions.some(({ id }: any) => reserved.has(id))).toBe(false);
		const [{ id }] = questions;
		const bank = await app.request("code.document", { key, name: "questions" });
		const task = await app.request("code.question", { key, progress: blank, id });
		expect(task).toMatchObject({ t: "question", id });
		const answer = { kind: "question", response: responseTo(bank.questions.find((one: any) => one.id === id).question) };
		const learnt = await app.request("code.did", { key, progress: blank, question: id, answer, help: { hintShown: false, materialVisible: false } });
		expect(learnt).toMatchObject({ told: { credit: 1, says: "Right.", key: [] }, records: { check: { score: 1, topic: "local/jotter" } }, progress: { questions: { [id]: { right: true } } } });
		// Given again at once it only shows that it had just been seen.
		const twice = await app.request("code.did", { key, progress: learnt.progress, question: id, answer });
		expect(twice.told.aside).toBe("You saw the answer not long ago, so this counts as answered with help.");
		expect((await app.request("code.standing", { key, progress: learnt.progress })).due).toBe(0);
		const later = rested(learnt.progress, 24 * 40);
		expect((await app.request("code.standing", { key, progress: later })).due).toBe(1);
		expect((await app.request("code.round", { key, progress: later, about: {} })).questions[0].id).toBe(id);
		expect((await app.request("code.practice", { key, progress: later })).soFar).toEqual([expect.objectContaining({ right: 1, answered: 1, due: 1 })]);
		// One part of the code, or one file.
		const { modules } = begin;
		if (modules.length) expect((await app.request("code.round", { key, progress: blank, about: { module: modules[0].path } })).questions.length).toBeGreaterThan(0);
	});
});
