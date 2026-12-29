import { expect, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { createLearnerProfileStore } from "../components/LearnerProfileTab";
import { KeatingStorage } from "../keating/storage";

test("clearing the profile also forgets what the learner said about themselves in chats", async () => {
	Object.defineProperty(globalThis, "indexedDB", { configurable: true, writable: true, value: new IDBFactory() });
	const storage = new KeatingStorage();
	await storage.rememberLearnerProfileBelief({ category: "interest", value: "baking", source: "explicit", evidence: "I like baking." }, [{ role: "user", content: "I like baking." }]);
	await storage.recordQuestionCheck({ topic: "ratios", question: "2:4?", answer: "1:2", score: 1, grading: "auto" });

	await createLearnerProfileStore(storage).reset();

	const state = await storage.getLearnerState();
	expect(state.profileBeliefs).toEqual([]);
	expect(state.topicProfiles.map(({ topic }) => topic)).toEqual(["ratios"]);
});
