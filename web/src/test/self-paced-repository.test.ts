import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { buildCourse, buildQuestions, checkCitation, type CodebaseCourse, type QuestionBank } from "../../../shared/codebase/index.js";
import { begunCourses, copyOf, linkedRepository } from "../components/self-paced/repositories";
import { emptyCourse, reservedQuestions, withActivity } from "../keating/codebase/course-progress";
import { emptyProgress } from "../keating/codebase/progress";
import { listCodebases, loadProgress, resetCodebaseStore, saveCodebase, saveProgress, saveTexts, snapshotId, type SavedCodebase } from "../keating/codebase/store";
import { createPrepare, openKept, prepareActivityMaterial, type Complete } from "../keating/self-paced/agent";
import { createCourse, validateCourseSource, type CourseEvidence, type SelfPacedCourse } from "../keating/self-paced/contract";
import { PrepBlockedError } from "../keating/self-paced/jobs";
import { canSettle, isKeyed } from "../keating/self-paced/questions";
import { answered, openRepository, sourceOf } from "../keating/self-paced/repository";
import { jotter } from "./fixtures/jotter";
import { freshStore, HOUR, PLAN, T0, WRITTEN } from "./fixtures/self-paced";

const KEY = "acme/jotter";
let bank: QuestionBank;
let course: CodebaseCourse;
let codebase: SavedCodebase;

/** A repository that somebody opened here before, with the text of every file. */
async function keepCopy(change: Partial<SavedCodebase> = {}): Promise<SavedCodebase> {
	const { index, files, tour } = await jotter();
	bank ??= buildQuestions(index, files, { tour });
	course ??= buildCourse(index, files, { tour, questions: bank });
	const repo = { ...index.repo, kind: "github" as const, owner: "acme", name: "jotter", ...change.repo };
	const kept: SavedCodebase = {
		key: KEY, ref: null, defaultBranch: "main", description: null, origin: "indexed", languages: ["TypeScript"], files: index.files.length, lines: index.stats.lines, questions: bank.questions.length,
		savedAt: T0, openedAt: T0, checkedAt: T0, documents: { index: { ...index, repo }, tour, questions: bank, course, updates: [], blobs: {} }, ...change, repo,
	};
	await saveCodebase(kept);
	await saveTexts(snapshotId(repo), files);
	return kept;
}

const originals = ["indexedDB", "IDBKeyRange"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
afterAll(() => {
	resetCodebaseStore();
	for (const [key, original] of originals) {
		if (original) Object.defineProperty(globalThis, key, original);
		else Reflect.deleteProperty(globalThis, key);
	}
});

beforeEach(async () => {
	Object.defineProperty(globalThis, "indexedDB", { configurable: true, writable: true, value: new IDBFactory() });
	Object.defineProperty(globalThis, "IDBKeyRange", { configurable: true, writable: true, value: IDBKeyRange });
	resetCodebaseStore();
	codebase = await keepCopy();
});

const courseAbout = (path: string): SelfPacedCourse => createCourse({ ...PLAN, activities: PLAN.activities.map((one) => ({ ...one, source: { label: path } })) }, validateCourseSource(sourceOf(codebase)), { id: "c1", now: T0, by: "agent", status: "active" });
const reply = (value: object): Complete => async () => ({ text: JSON.stringify(value), tokens: 500, model: "test-model" });

describe("a repository as the source of a course", () => {
	test("is opened from its copy on this device, with the text of its files", async () => {
		const { files } = await jotter();
		const opened = (await openRepository(KEY))!;
		expect(Object.fromEntries(opened.files)).toEqual(Object.fromEntries(files));
		expect(opened.map).toContain("src/");
		expect(await openRepository("acme/gone")).toBeUndefined();
	});

	test("keeps back what the checkpoints of its own course will ask", async () => {
		const reserved = reservedQuestions(course, undefined);
		const { questions } = (await openRepository(KEY))!.questions;
		expect(reserved.size).toBeGreaterThan(0);
		expect(bank.questions.some(({ id }) => reserved.has(id))).toBe(true);
		expect(questions.some(({ id }) => reserved.has(id))).toBe(false);
		expect(questions.length).toBe(bank.questions.filter(({ id }) => !reserved.has(id)).length);
	});

	test("says where it is kept, and which address and which name its answers go under", () => {
		const url = `https://github.com/acme/jotter/tree/${codebase.repo.sha}`;
		expect(sourceOf(codebase)).toEqual({ kind: "repository", title: "acme/jotter", url, repository: { key: KEY, address: "acme/jotter", topic: "acme/jotter" } });
		expect(() => validateCourseSource({ kind: "repository", title: "acme/jotter" })).toThrow(/Open the repository first/);
	});

	test("gives an activity its own questions, code with its lines, and nothing twice", async () => {
		const { index, files } = await jotter();
		const store = freshStore();
		const course = courseAbout("src/search/rank.ts");
		const quoted = files.get("src/search/rank.ts")!.split("\n").slice(0, 8).join("\n");
		const written = { ...WRITTEN, explanation: `See:\n\n\`\`\`ts\n${quoted}\n\`\`\``, from: ["c1", "c99"] };
		const prepare = createPrepare(store, reply(written), { open: openKept });
		const asked = new Set<string>();
		for (const activity of course.activities.slice(1)) {
			const material = await prepare(course, activity, new AbortController().signal);
			expect(material.groundedIn).toBe("repository");
			expect(material.from).toEqual(["c1"]);
			expect(canSettle(material)).toBe(true);
			const own = material.questions.filter(({ about }) => about);
			for (const { id, about } of own) {
				expect(asked.has(id), id).toBe(false);
				asked.add(id);
				for (const citation of about!.citations) expect(checkCitation(index, citation)).toMatchObject({ ok: true });
			}
			const [origin] = material.origins!;
			expect(origin).toMatchObject({ path: "src/search/rank.ts", startLine: 1 });
			await store.putMaterial({ ...material, id: `c1:${activity.id}`, courseId: "c1", activityId: activity.id, fingerprint: "f", preparedAt: T0 });
		}
		expect(asked.size).toBeGreaterThan(1);
	});

	test("asks a model only for the questions its bank does not have", async () => {
		const requests: string[] = [];
		const listen: Complete = async ({ messages }) => { requests.push(JSON.stringify(messages)); return { text: JSON.stringify(WRITTEN), tokens: 1, model: "m" }; };
		const course = courseAbout("src/search/rank.ts");
		const { questions } = await prepareActivityMaterial(course, course.activities[1]!, listen, { open: openKept });
		const own = questions.filter(({ about }) => about).length;
		expect(own).toBeGreaterThan(0);
		expect(requests[0]).toContain(own >= 2 ? "Then 1 open question." : "Then 1 question with a key and 1 open question.");
		// With nothing left in the bank, it is asked for all of them.
		await prepareActivityMaterial(course, course.activities[1]!, listen, { open: openKept, used: new Set(bank.questions.map(({ id }) => id)) });
		expect(requests[1]).toContain("2 questions with a key");
	});

	test("that is gone stops the preparation and says what to do", async () => {
		const course = { ...courseAbout("src/search/rank.ts") };
		course.source = { ...course.source, repository: { ...course.source.repository!, key: "acme/gone" } };
		const failed = await prepareActivityMaterial(course, course.activities[1]!, reply(WRITTEN), { open: openKept }).catch((error: unknown) => error);
		expect(failed).toBeInstanceOf(PrepBlockedError);
		expect(String(failed)).toContain("Open the repository again");
	});

	test("hears about answers to its questions, and loses none of two that come at once", async () => {
		const [first, second] = bank.questions as [QuestionBank["questions"][number], QuestionBank["questions"][number]];
		const evidence = (kind: CourseEvidence["kind"], at: number): CourseEvidence => ({ id: `e${at}`, courseId: "c1", activityId: "practice", kind, at });
		await Promise.all([answered(KEY, first, 1, evidence("independent", T0 + 1)), answered(KEY, second, 1, evidence("assisted", T0 + 2))]);
		const { questions, sha } = (await loadProgress(KEY))!;
		expect(sha).toBe(codebase.repo.sha);
		// Right with help is not right yet: it comes back soon.
		expect([questions[first.id], questions[second.id]]).toMatchObject([{ attempts: 1, right: true }, { attempts: 1, right: false }]);
	});
});

describe("links to repositories", () => {
	test("are told from the names of papers and topics", () => {
		for (const link of ["https://github.com/honojs/hono", "github.com/honojs/hono", " https://github.com/honojs/hono/tree/main/src ", "git@github.com:honojs/hono.git"]) expect(linkedRepository(link), link).toMatchObject({ owner: "honojs", repo: "hono" });
		for (const topic of ["", "TCP/IP", "client/server", "Attention Is All You Need", "https://arxiv.org/abs/1706.03762", "https://example.com/a/b", "https://github.com", "github.com/about"]) expect(linkedRepository(topic), topic).toBeUndefined();
	});

	test("find the copy on this device, whatever the case, and that of a folder only for its folder", async () => {
		await keepCopy({ key: `${KEY}/src`, repo: { ...codebase.repo, subpath: "src" } });
		expect((await copyOf(linkedRepository("https://github.com/Acme/Jotter")!))?.key).toBe(KEY);
		expect((await copyOf(linkedRepository("https://github.com/acme/jotter/tree/main/src")!))?.key).toBe(`${KEY}/src`);
		expect(await copyOf(linkedRepository("https://github.com/acme/other")!)).toBeUndefined();
	});
});

test("courses that were begun are listed with what comes next, the latest first", async () => {
	const [lesson] = course.units[0]!.lessons;
	const begun = (key: string, studiedAt: number) => ({ ...emptyProgress(key, codebase.repo.sha, T0), studiedAt, course: withActivity(emptyCourse(T0), lesson!.activities[0]!.id, "exposure", undefined, T0) });
	expect(await begunCourses(T0)).toEqual([]);
	await saveProgress({ ...emptyProgress(KEY, codebase.repo.sha, T0), course: emptyCourse(T0) });
	expect(await begunCourses(T0)).toEqual([]);

	await saveProgress(begun(KEY, T0 + HOUR));
	// This copy moved on, so its course is made again when it is opened. There is nothing to say about it before.
	const { course: _none, ...documents } = codebase.documents;
	await keepCopy({ key: "acme/later", repo: { ...codebase.repo, name: "later" }, documents });
	await saveProgress(begun("acme/later", T0 + 2 * HOUR));
	expect((await listCodebases()).length).toBe(2);
	const [later, first] = await begunCourses(T0 + 3 * HOUR);
	expect(later).toEqual({ key: "acme/later", name: "acme/later", address: "acme/later", studiedAt: T0 + 2 * HOUR });
	expect(first).toMatchObject({ key: KEY, name: KEY, address: KEY, units: { shown: 0, total: course.units.length }, next: { eyebrow: "Go on where you were", title: lesson!.title, at: { lesson: lesson!.id } } });
});
