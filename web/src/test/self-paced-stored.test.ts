import "fake-indexeddb/auto";
import { describe, expect, test } from "bun:test";
import { createPrepare, type Complete } from "../keating/self-paced/agent";
import { activityFingerprint, courseProgress, exportCourseMarkdown, summarizeCourse, type ActivityMaterial, type CourseEvidence, type SelfPacedCourse } from "../keating/self-paced/contract";
import { compareAnswer, editCoursePlan, recordRead, reviewAnswer, submitAnswer } from "../keating/self-paced/controller";
import { describeQueue, enqueueCoursePreparation, prepareAgain, runCoursePreparation, type PrepJob } from "../keating/self-paced/jobs";
import { canSettle, isKeyed, keyedResponse } from "../keating/self-paced/questions";
import before from "./fixtures/self-paced-before.json";
import { freshStore, HOUR, inWords, T0, WRITTEN } from "./fixtures/self-paced";

/**
 * A course as it stood on somebody's device before questions had keys. The code
 * of that time wrote every row of the fixture, and also what it made of them:
 * `then` three hours into the course, `later` after fourteen.
 */
const course = before.course as SelfPacedCourse;
const materials = before.materials as ActivityMaterial[];
const evidence = before.evidence as CourseEvidence[];
const jobs = before.jobs as PrepJob[];
const none = { hintShown: false, materialVisible: false };
const quiet = { remember: async () => {}, review: async () => undefined };
const exclusive = async <T,>(_name: string, work: () => Promise<T>) => work();

async function onDevice() {
	const store = freshStore();
	await store.putCourse(course);
	for (const row of materials) await store.putMaterial(row);
	for (const row of evidence) await store.addEvidence(row);
	for (const row of jobs) await store.putJob(row);
	return store;
}
const states = (now: number, rows: readonly CourseEvidence[] = evidence) => courseProgress(course, rows, now).map(({ activity, state, evidence, blockedBy, availableAt }) => ({ id: activity.id, state, evidence, blockedBy, ...(availableAt ? { availableAt } : {}) }));

describe("a course from before questions had keys", () => {
	test("stands where the learner left it", async () => {
		const store = await onDevice();
		expect(await store.getCourse(course.id)).toEqual(course);
		expect(states(T0 + 3 * HOUR, await store.listEvidence(course.id))).toEqual(before.then as ReturnType<typeof states>);
		expect(states(T0 + 14 * HOUR)).toEqual(before.later as ReturnType<typeof states>);
		const { next, ...summary } = summarizeCourse(courseProgress(course, evidence, T0 + 3 * HOUR));
		expect({ ...summary, next: next?.activity.id }).toEqual(before.summary as unknown as typeof summary & { next: string });
	});

	test("has nothing prepared again, and nothing charged", async () => {
		const store = await onDevice();
		for (const activity of course.activities) expect(activityFingerprint(course, activity)).toBe(materials.find(({ activityId }) => activityId === activity.id)!.fingerprint);
		expect(await enqueueCoursePreparation(store, course, T0 + 3 * HOUR)).toBe(0);
		expect(await runCoursePreparation({ store, courseId: course.id, exclusive, prepare: async () => { throw new Error("nothing is to be prepared"); } })).toBe("idle");
		expect(describeQueue(course, await store.listJobs(course.id))).toMatchObject({ queued: 0, running: 0, failed: 0, done: 5 });
		expect(await store.getCourse(course.id)).toEqual(course);
	});

	test("still takes answers to its questions, in words, and they count for what they are", async () => {
		const store = await onDevice();
		const more = materials.find(({ activityId }) => activityId === "more")!;
		expect(more.questions.some(isKeyed)).toBe(false);
		const saved = await submitAnswer(store, { courseId: course.id, activityId: "more", response: inWords(more.questions[1]!, "One head looks at order, another at meaning."), help: none }, more, { ...quiet, now: T0 + 3 * HOUR });
		expect(saved).toMatchObject({ questionId: "more-q2", kind: "independent", prompt: "Give an example of more." });
		expect(saved.verdict).toBeUndefined();
		// The learner's own comparison does not complete what a marked answer used to.
		await compareAnswer(store, saved, "met", { ...quiet, now: T0 + 3 * HOUR });
		expect(states(T0 + 4 * HOUR, await store.listEvidence(course.id)).find(({ id }) => id === "more")!.state).toBe("available");
	});

	test("can still have an answer read that nobody marked at the time", async () => {
		const store = await onDevice();
		const unread = evidence.find(({ activityId }) => activityId === "more")!;
		const more = materials.find(({ activityId }) => activityId === "more")!;
		const asked: unknown[] = [];
		await reviewAnswer(store, unread, more.questions[0]!, { ...quiet, now: T0 + 3 * HOUR, review: async (input) => { asked.push(input); return undefined; } });
		expect(asked).toEqual([{ id: unread.id, question: "Explain more.", learnerAnswer: "Several views at once", rubric: "What more is for." }]);
		expect(await store.listEvidence(course.id)).toHaveLength(evidence.length);
	});

	test("gets questions with a key when the learner asks for others, and is completed with them", async () => {
		const store = await onDevice();
		expect(materials.every((material) => !canSettle(material))).toBe(true);
		await prepareAgain(store, course, "apply", T0 + 3 * HOUR);
		const complete: Complete = async () => ({ text: JSON.stringify(WRITTEN), tokens: 700, model: "m" });
		expect(await runCoursePreparation({ store, courseId: course.id, exclusive, prepare: createPrepare(store, complete), now: () => T0 + 3 * HOUR })).toBe("drained");
		const apply = (await store.listMaterials(course.id)).find(({ activityId }) => activityId === "apply")!;
		expect(canSettle(apply)).toBe(true);
		for (const question of apply.questions.filter(isKeyed)) await submitAnswer(store, { courseId: course.id, activityId: "apply", response: keyedResponse(question)!, help: none }, apply, { ...quiet, now: T0 + 4 * HOUR });
		expect((await store.getCourse(course.id))!.status).toBe("completed");
		// Only the activity that was asked for was prepared again.
		expect((await store.listMaterials(course.id)).filter(({ activityId }) => activityId !== "apply")).toEqual(materials.filter(({ activityId }) => activityId !== "apply"));
	});

	test("can be read on, edited and kept as text", async () => {
		const store = await onDevice();
		await recordRead(store, course.id, "practice", T0 + 3 * HOUR);
		expect(states(T0 + 3 * HOUR, await store.listEvidence(course.id)).find(({ id }) => id === "practice")!.state).toBe("done");
		await editCoursePlan(store, course.id, { title: "Attention, properly" }, "Edited the title.", T0 + 3 * HOUR);
		expect((await store.listJobs(course.id)).every(({ status }) => status === "succeeded")).toBe(true);
		const text = exportCourseMarkdown(course, evidence, materials, T0 + 3 * HOUR);
		for (const part of ["Large scores flatten softmax", "> Explain practice.", "_Keating's feedback (AI):_ That is met."]) expect(text).toContain(part);
	});
});
